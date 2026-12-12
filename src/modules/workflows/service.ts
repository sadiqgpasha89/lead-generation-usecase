import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accounts, accountStatusEnum, audienceLists, memberships, scoreSnapshots, users, workflowRuns, workflows, workflowTasks, workflowVersions,
  type WorkflowAction, type WorkflowActionResult, type WorkflowDefinition, type WorkflowEvent, type WorkflowTrigger,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { AppError, conflict, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { hashObject } from "@/lib/crypto";
import { scoreAccount } from "@/modules/scoring/service";
import { approvals } from "@/db/schema";
import { readSettings } from "@/modules/governance/kill-switch";
import { addAccountsFromWorkflow } from "@/modules/audiences/service";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";

/**
 * Rule-based automation. A workflow is a trigger, deterministic conditions and a short list of internal actions.
 * No action here sends external communication, calls an outside URL or changes CRM data. Actions that change
 * account data in a way people rely on (change_status) wait for a human approval on every run. Models never evaluate conditions.
 */
export const TRIGGERS = ["signal_accepted", "intent_trend", "account_status_changed", "contact_coverage_gap"] as const satisfies readonly WorkflowTrigger[];
export const MAX_ATTEMPTS = 3;
export const MAX_ACTIONS = 5;
/** Accounts in these states are never acted on, whatever the rule says. */
export const PROTECTED_STATUSES = ["customer", "competitor", "partner", "excluded", "archived"] as const;
const DRAIN_BATCH = 25;

export const conditionsSchema = z.object({
  minFitScore: z.coerce.number().int().min(0).max(100).optional(),
  countries: z.array(z.string().trim().toUpperCase().length(2)).max(30).optional(),
  industries: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  signalTypes: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  minSignalConfidence: z.coerce.number().min(0).max(1).optional(),
  intentTopicIds: z.array(z.uuid()).max(30).optional(),
  minIntentScore: z.coerce.number().int().min(0).max(100).optional(),
  trends: z.array(z.enum(["new", "rising"])).max(2).optional(),
  toStatuses: z.array(z.enum(accountStatusEnum.enumValues)).max(7).optional(),
}).strict().transform((c) => Object.fromEntries(Object.entries(c).filter(([, v]) => !(Array.isArray(v) && v.length === 0))) as typeof c);

export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create_task"), title: z.string().trim().min(3).max(120), body: z.string().trim().max(500).optional(), assignTo: z.union([z.enum(["account_owner", "unassigned"]), z.object({ userId: z.uuid() })]).default("account_owner") }),
  z.object({ type: z.literal("add_to_audience"), audienceId: z.uuid() }),
  z.object({ type: z.literal("assign_owner"), userId: z.uuid() }),
  z.object({ type: z.literal("enrich_contacts") }),
  z.object({ type: z.literal("sync_to_crm") }),
  z.object({ type: z.literal("change_status"), toStatus: z.enum(["prospect", "former_customer", "excluded", "archived"]) }),
]);

/** Actions that never run without a recorded approval for this exact run, action and account state. */
export const NEEDS_APPROVAL: readonly WorkflowAction["type"][] = ["change_status", "sync_to_crm"];
export const APPROVAL_DAYS = 7;

export const definitionSchema = z.object({ conditions: conditionsSchema.default({}), actions: z.array(actionSchema).min(1).max(MAX_ACTIONS) });

/** Conditions that only make sense for one trigger. Shared conditions (fit score, country, industry) apply to all. */
const SPECIFIC: Record<WorkflowTrigger, readonly (keyof WorkflowDefinition["conditions"])[]> = {
  signal_accepted: ["signalTypes", "minSignalConfidence"],
  intent_trend: ["intentTopicIds", "minIntentScore", "trends"],
  account_status_changed: ["toStatuses"],
  contact_coverage_gap: [],
};

/** Pure: rejects conditions that cannot apply to the chosen trigger, and actions that could re-trigger it. */
export function validateForTrigger(trigger: WorkflowTrigger, def: WorkflowDefinition): void {
  const allowed = new Set<string>(SPECIFIC[trigger]);
  const wrong = Object.values(SPECIFIC).flat().filter((k) => !allowed.has(k) && def.conditions[k] !== undefined);
  if (wrong.length) throw invalid(`Condition ${wrong.join(", ")} does not apply to the ${trigger} trigger.`);
  // A coverage gap is raised by an enrichment run, so enriching in response could loop.
  if (trigger === "contact_coverage_gap" && def.actions.some((a) => a.type === "enrich_contacts")) throw invalid("A coverage-gap workflow cannot start contact enrichment, because enrichment is what raises the gap.");
}

export type Facts = { status: string; country: string | null; industry: string | null; fitScore: number | null; ownerUserId: string | null };
export type Check = { name: string; ok: boolean; detail: string };

/** Pure and deterministic. The first check is a fixed safety rule that rules cannot remove. */
export function evaluate(def: WorkflowDefinition, event: WorkflowEvent, facts: Facts): { matched: boolean; checks: Check[] } {
  const c = def.conditions;
  const checks: Check[] = [{ name: "account_eligible", ok: !(PROTECTED_STATUSES as readonly string[]).includes(facts.status), detail: `Account status is ${facts.status}` }];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  if (c.minFitScore !== undefined) add("minFitScore", facts.fitScore !== null && facts.fitScore >= c.minFitScore, facts.fitScore === null ? "No fit score yet" : `Fit score ${facts.fitScore}, need ${c.minFitScore}`);
  if (c.countries?.length) add("countries", !!facts.country && c.countries.includes(facts.country.toUpperCase()), `Country ${facts.country ?? "unknown"}`);
  if (c.industries?.length) add("industries", !!facts.industry && c.industries.some((i) => i.toLowerCase() === facts.industry!.toLowerCase()), `Industry ${facts.industry ?? "unknown"}`);
  if (c.signalTypes?.length) add("signalTypes", !!event.signalType && c.signalTypes.includes(event.signalType), `Signal type ${event.signalType ?? "n/a"}`);
  if (c.minSignalConfidence !== undefined) add("minSignalConfidence", (event.confidence ?? 0) >= c.minSignalConfidence, `Confidence ${event.confidence ?? "n/a"}, need ${c.minSignalConfidence}`);
  if (c.intentTopicIds?.length) add("intentTopicIds", !!event.topicId && c.intentTopicIds.includes(event.topicId), "Topic is in the allowed list");
  if (c.minIntentScore !== undefined) add("minIntentScore", (event.score ?? 0) >= c.minIntentScore, `Intent score ${event.score ?? "n/a"}, need ${c.minIntentScore}`);
  if (c.toStatuses?.length) add("toStatuses", !!event.toStatus && c.toStatuses.includes(event.toStatus), `Moved to ${event.toStatus ?? "n/a"}`);
  if (c.trends?.length) add("trends", !!event.trend && (c.trends as string[]).includes(event.trend), `Trend ${event.trend ?? "n/a"}`);
  return { matched: checks.every((x) => x.ok), checks };
}

export function describeAction(a: WorkflowAction): string {
  switch (a.type) {
    case "create_task": return `Create task "${a.title}"`;
    case "add_to_audience": return "Add the account to a static audience";
    case "assign_owner": return "Assign an owner if the account has none";
    case "enrich_contacts": return "Run the contact enrichment waterfall";
    case "sync_to_crm": return "Send fit score and top signal to HubSpot, creating the company if none matches (needs approval)";
    case "change_status": return `Change the account status to ${a.toStatus.replace("_", " ")} (needs approval)`;
  }
}

async function loadFacts(tx: Tx, org: string, accountId: string): Promise<Facts | null> {
  const [a] = await tx.select({ status: accounts.status, country: accounts.countryCode, industry: accounts.industry, owner: accounts.ownerUserId }).from(accounts)
    .where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
  if (!a) return null;
  const [s] = await tx.select({ score: sql<number | null>`max(${scoreSnapshots.totalScore})` }).from(scoreSnapshots)
    .where(and(eq(scoreSnapshots.organizationId, org), eq(scoreSnapshots.accountId, accountId), eq(scoreSnapshots.isLatest, true), eq(scoreSnapshots.excluded, false)));
  return { status: a.status, country: a.country, industry: a.industry, fitScore: s?.score ?? null, ownerUserId: a.owner };
}

/** Authority cannot be gained by wrapping an action in a workflow: whoever saves or activates it must hold the permission the action normally needs. */
function assertActionPermissions(ctx: Ctx, def: WorkflowDefinition): void {
  if (def.actions.some((a) => a.type === "sync_to_crm")) authorize(ctx, "crm:sync");
  if (def.actions.some((a) => a.type === "change_status")) authorize(ctx, "account:write");
}

async function checkReferences(tx: Tx, org: string, def: WorkflowDefinition): Promise<void> {
  const memberIds = new Set<string>();
  for (const a of def.actions) {
    if (a.type === "add_to_audience") {
      const [row] = await tx.select({ kind: audienceLists.kind, archivedAt: audienceLists.archivedAt }).from(audienceLists).where(and(eq(audienceLists.organizationId, org), eq(audienceLists.id, a.audienceId)));
      if (!row) throw invalid("An action refers to an audience that does not exist.");
      if (row.kind !== "static" || row.archivedAt) throw invalid("Workflows can only add accounts to an active static audience.");
    }
    const uid = a.type === "assign_owner" ? a.userId : a.type === "create_task" && typeof a.assignTo === "object" ? a.assignTo.userId : null;
    if (uid) memberIds.add(uid);
  }
  if (memberIds.size) {
    const rows = await tx.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, org), eq(memberships.status, "active"), inArray(memberships.userId, [...memberIds])));
    if (rows.length !== memberIds.size) throw invalid("An action refers to a user who is not an active member of this workspace.");
  }
}

/* ───── event intake: called inside the originating transaction ───── */

/** Queues a run for every active workflow whose conditions match. Cheap, idempotent, and never executes actions. */
export async function dispatchEvent(tx: Tx, org: string, event: WorkflowEvent, now = new Date()): Promise<number> {
  const rules = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org), eq(workflows.trigger, event.trigger), eq(workflows.status, "active")));
  if (!rules.length) return 0;
  const facts = await loadFacts(tx, org, event.accountId);
  if (!facts) return 0;
  let queued = 0;
  for (const rule of rules) {
    if (rule.activeVersion === null) continue;
    const [v] = await tx.select({ definition: workflowVersions.definition }).from(workflowVersions).where(and(eq(workflowVersions.workflowId, rule.id), eq(workflowVersions.version, rule.activeVersion)));
    if (!v || !evaluate(v.definition, event, facts).matched) continue;
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(workflowRuns)
      .where(and(eq(workflowRuns.workflowId, rule.id), gte(workflowRuns.createdAt, new Date(now.getTime() - 3_600_000)), sql`${workflowRuns.status} <> 'rate_limited'`));
    const limited = n >= rule.maxRunsPerHour;
    const [row] = await tx.insert(workflowRuns).values({
      organizationId: org, workflowId: rule.id, version: rule.activeVersion, accountId: event.accountId, dedupeKey: `${event.trigger}:${event.refId}`, event,
      status: limited ? "rate_limited" : "pending", finishedAt: limited ? now : null, errorCode: limited ? "RATE_LIMITED" : null,
    }).onConflictDoNothing().returning({ id: workflowRuns.id });
    if (row && !limited) queued++;
  }
  return queued;
}

/* ───── execution: runs after the originating transaction commits ───── */

const systemActor = (organizationId: string) => ({ organizationId, actorType: "system" as const });

async function runAction(org: string, runId: string, index: number, action: WorkflowAction, accountId: string): Promise<WorkflowActionResult> {
  const done = (detail: string): WorkflowActionResult => ({ index, type: action.type, status: "done", detail });
  switch (action.type) {
    case "create_task": {
      return withTenant(org, async (tx) => {
        let assignee: string | null = null;
        if (typeof action.assignTo === "object") assignee = action.assignTo.userId;
        else if (action.assignTo === "account_owner") assignee = (await tx.select({ o: accounts.ownerUserId }).from(accounts).where(eq(accounts.id, accountId)))[0]?.o ?? null;
        await tx.insert(workflowTasks).values({ organizationId: org, accountId, runId, actionIndex: index, title: action.title, body: action.body, assigneeUserId: assignee }).onConflictDoNothing();
        return done(assignee ? "Task created and assigned." : "Task created (unassigned).");
      });
    }
    case "add_to_audience": {
      const r = await addAccountsFromWorkflow(org, action.audienceId, [accountId], `workflow:${runId.slice(0, 8)}`);
      return done(r.added ? "Added to audience." : "Already in the audience.");
    }
    case "assign_owner": {
      return withTenant(org, async (tx) => {
        const rows = await tx.update(accounts).set({ ownerUserId: action.userId }).where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId), isNull(accounts.ownerUserId))).returning({ id: accounts.id });
        return rows.length ? done("Owner assigned.") : { index, type: action.type, status: "skipped", detail: "Account already has an owner; it was not changed." };
      });
    }
    case "sync_to_crm": {
      const { syncAccountForWorkflow } = await import("@/modules/crm/service"); // dynamic: keeps the CRM client out of workflow module load
      const r = await syncAccountForWorkflow(org, accountId, runId);
      if (r.status === "failed") throw new AppError("PROVIDER_UNAVAILABLE", r.detail);
      return { index, type: action.type, status: r.status === "done" ? "done" : "skipped", detail: r.detail };
    }
    case "change_status": {
      return withTenant(org, async (tx) => {
        const [a] = await tx.select({ status: accounts.status }).from(accounts).where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId), isNull(accounts.deletedAt))).for("update");
        if (!a) return { index, type: action.type, status: "skipped", detail: "Account no longer exists." };
        if ((PROTECTED_STATUSES as readonly string[]).includes(a.status)) return { index, type: action.type, status: "skipped", detail: `Account is ${a.status}; it was not changed.` };
        if (a.status === action.toStatus) return { index, type: action.type, status: "skipped", detail: "Account already has that status." };
        await tx.update(accounts).set({ status: action.toStatus }).where(eq(accounts.id, accountId));
        await scoreAccount(tx, org, accountId);
        // Deliberately does not raise account_status_changed, so workflows cannot trigger each other.
        await audit(tx, systemActor(org), { action: "workflow.account_status_changed", objectType: "account", objectId: accountId, details: { runId, from: a.status, to: action.toStatus } });
        return done(`Status changed from ${a.status} to ${action.toStatus}.`);
      });
    }
    case "enrich_contacts": {
      const { launch } = await import("@/workflows/launch"); // dynamic: avoids an import cycle through the research workflow
      await launch(org, { name: "enrichAccount", args: [accountId] }, { idempotencyKey: `wf:${runId}:${index}`, parentObjectType: "account", parentObjectId: accountId, inputSummary: { accountId, workflowRunId: runId } });
      return done("Contact enrichment started.");
    }
  }
}

/* ───── approval gate ───── */
const gateHash = (runId: string, index: number, action: WorkflowAction, accountId: string, status: string) => hashObject({ runId, index, action, accountId, status });
type Gate = { kind: "approved" } | { kind: "waiting" } | { kind: "blocked"; code: string; detail: string };

/** Looks for an approval of exactly this run, action and current account status; asks for one if none exists. */
async function approvalGate(org: string, runId: string, index: number, action: WorkflowAction, accountId: string, workflowId: string, version: number): Promise<Gate> {
  return withTenant(org, async (tx) => {
    const [acct] = await tx.select({ status: accounts.status }).from(accounts).where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId)));
    if (!acct) return { kind: "blocked", code: "ACCOUNT_MISSING", detail: "Account no longer exists." };
    const hash = gateHash(runId, index, action, accountId, acct.status);
    const rows = await tx.select().from(approvals).where(and(eq(approvals.organizationId, org), eq(approvals.objectType, "workflow_action"), eq(approvals.objectId, runId))).orderBy(desc(approvals.createdAt));
    const current = rows.find((r) => r.objectVersionHash === hash);
    // An approval made for a different account state no longer applies.
    for (const r of rows) if (r.status === "pending" && r.objectVersionHash !== hash) await tx.update(approvals).set({ status: "stale" }).where(eq(approvals.id, r.id));
    if (current) {
      if (current.status === "approved") return current.expiresAt > new Date() ? { kind: "approved" } : { kind: "blocked", code: "APPROVAL_EXPIRED", detail: "The approval expired before the action ran." };
      if (current.status === "pending") {
        if (current.expiresAt > new Date()) return { kind: "waiting" };
        await tx.update(approvals).set({ status: "expired" }).where(eq(approvals.id, current.id));
        return { kind: "blocked", code: "APPROVAL_EXPIRED", detail: "Nobody decided in time." };
      }
      return { kind: "blocked", code: current.status === "rejected" || current.status === "changes_requested" ? "APPROVAL_REJECTED" : "APPROVAL_EXPIRED", detail: `Approval ${current.status.replace("_", " ")}.` };
    }
    const [wf] = await tx.select({ activatedBy: workflows.activatedBy, name: workflows.name }).from(workflows).where(eq(workflows.id, workflowId));
    const [req] = await tx.insert(approvals).values({
      organizationId: org, objectType: "workflow_action", objectId: runId, objectVersionHash: hash, requestedBy: wf?.activatedBy ?? null,
      riskSummary: { audienceSize: 1, excluded: 0, flags: [describeAction(action), `Workflow: ${wf?.name ?? "unknown"}`], campaignVersion: version }, expiresAt: new Date(Date.now() + APPROVAL_DAYS * 86_400_000),
    }).returning({ id: approvals.id });
    await audit(tx, systemActor(org), { action: "workflow.approval_requested", objectType: "workflow", objectId: workflowId, details: { runId, approvalId: req!.id, actionIndex: index, type: action.type } });
    return { kind: "waiting" };
  });
}

/** Which kind of object an approval is for, so one decision endpoint can serve campaigns and workflow actions. */
export async function approvalKind(ctx: Ctx, approvalId: string): Promise<string | null> {
  return withTenant(ctx.organizationId, async (tx) => (await tx.select({ t: approvals.objectType }).from(approvals).where(and(eq(approvals.organizationId, ctx.organizationId), eq(approvals.id, approvalId))))[0]?.t ?? null);
}

export const workflowDecisionInput = z.object({ decision: z.enum(["approved", "rejected", "changes_requested"]), reason: z.string().trim().min(3).max(500) });

/** Decides an approval for a workflow action. The decision only stands if the account is still in the state the approver was shown. */
export async function decideWorkflowApproval(ctx: Ctx, approvalId: string, input: z.infer<typeof workflowDecisionInput>): Promise<void> {
  authorize(ctx, "workflow:manage");
  const outcome = await withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [approval] = await tx.select().from(approvals).where(and(eq(approvals.organizationId, org), eq(approvals.id, approvalId), eq(approvals.objectType, "workflow_action"))).for("update");
    if (!approval) throw notFound("Approval");
    if (approval.status !== "pending") throw conflict(`This request is already ${approval.status.replace("_", " ")}.`);
    if (approval.requestedBy === ctx.userId && !(await readSettings(tx, org)).settings.allowSelfApproval) throw new AppError("FORBIDDEN", "You cannot approve an action of a workflow you activated.");
    const [run] = await tx.select().from(workflowRuns).where(eq(workflowRuns.id, approval.objectId)).for("update");
    const [rule] = run ? await tx.select().from(workflows).where(eq(workflows.id, run.workflowId)) : [];
    const [v] = run ? await tx.select({ definition: workflowVersions.definition }).from(workflowVersions).where(and(eq(workflowVersions.workflowId, run.workflowId), eq(workflowVersions.version, run.version))) : [];
    const [acct] = run ? await tx.select({ status: accounts.status }).from(accounts).where(eq(accounts.id, run.accountId)) : [];
    const index = v && run ? v.definition.actions.findIndex((a, i) => gateHash(run.id, i, a, run.accountId, acct?.status ?? "") === approval.objectVersionHash) : -1;
    if (!run || !rule || run.status !== "awaiting_approval" || index < 0 || approval.expiresAt <= new Date()) {
      await tx.update(approvals).set({ status: approval.expiresAt <= new Date() ? "expired" : "stale" }).where(eq(approvals.id, approvalId));
      if (run?.status === "awaiting_approval") await tx.update(workflowRuns).set({ status: "cancelled", errorCode: "APPROVAL_STALE", finishedAt: new Date() }).where(eq(workflowRuns.id, run.id));
      return "stale" as const;
    }
    await tx.update(approvals).set({ status: input.decision, approverUserId: ctx.userId, decisionReason: input.reason, decidedAt: new Date() }).where(eq(approvals.id, approvalId));
    await audit(tx, ctx, { action: `workflow.action_${input.decision}`, objectType: "workflow", objectId: run.workflowId, reason: input.reason, details: { runId: run.id, approvalId, actionIndex: index, type: v!.definition.actions[index]!.type } });
    if (input.decision === "approved") await tx.update(workflowRuns).set({ status: "pending" }).where(eq(workflowRuns.id, run.id));
    else await tx.update(workflowRuns).set({ status: "cancelled", errorCode: "APPROVAL_REJECTED", finishedAt: new Date() }).where(eq(workflowRuns.id, run.id));
    return input.decision;
  });
  if (outcome === "stale") throw new AppError("APPROVAL_REQUIRED", "The request expired or the account changed. It was closed; a new request is made if the rule fires again.");
  if (outcome === "approved") await drainRuns(ctx.organizationId, 5);
}

/** Closes approvals nobody decided in time and cancels their runs. Called by the daily maintenance run. */
export async function expireWorkflowApprovals(org: string): Promise<number> {
  return withTenant(org, async (tx) => {
    const old = await tx.update(approvals).set({ status: "expired" }).where(and(eq(approvals.organizationId, org), eq(approvals.objectType, "workflow_action"), eq(approvals.status, "pending"), lt(approvals.expiresAt, new Date()))).returning({ runId: approvals.objectId });
    if (old.length) await tx.update(workflowRuns).set({ status: "cancelled", errorCode: "APPROVAL_EXPIRED", finishedAt: new Date() }).where(and(eq(workflowRuns.organizationId, org), eq(workflowRuns.status, "awaiting_approval"), inArray(workflowRuns.id, old.map((o) => o.runId))));
    return old.length;
  });
}

export async function listWorkflowApprovals(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => tx.select({
    id: approvals.id, status: approvals.status, createdAt: approvals.createdAt, expiresAt: approvals.expiresAt, decidedAt: approvals.decidedAt, decisionReason: approvals.decisionReason, requestedBy: approvals.requestedBy,
    flags: sql<string[]>`${approvals.riskSummary}->'flags'`, runId: workflowRuns.id, workflowId: workflows.id, workflowName: workflows.name, accountId: accounts.id, accountName: accounts.legalName, accountStatus: accounts.status,
  }).from(approvals).innerJoin(workflowRuns, eq(workflowRuns.id, approvals.objectId)).innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId)).innerJoin(accounts, eq(accounts.id, workflowRuns.accountId))
    .where(and(eq(approvals.organizationId, ctx.organizationId), eq(approvals.objectType, "workflow_action")))
    .orderBy(sql`case when ${approvals.status} = 'pending' then 0 else 1 end`, desc(approvals.createdAt)).limit(50));
}

/** Executes one queued run. Actions are idempotent, so a retry after a partial failure is safe. */
export async function processRun(org: string, runId: string): Promise<"succeeded" | "failed" | "dead" | "cancelled" | "skipped"> {
  const loaded = await withTenant(org, async (tx) => {
    const [run] = await tx.select().from(workflowRuns).where(and(eq(workflowRuns.organizationId, org), eq(workflowRuns.id, runId), inArray(workflowRuns.status, ["pending", "failed"])));
    if (!run) return null;
    const [rule] = await tx.select().from(workflows).where(eq(workflows.id, run.workflowId));
    const [v] = await tx.select({ definition: workflowVersions.definition }).from(workflowVersions).where(and(eq(workflowVersions.workflowId, run.workflowId), eq(workflowVersions.version, run.version)));
    return { run, rule, definition: v?.definition };
  });
  if (!loaded) return "skipped";
  const { run, rule, definition } = loaded;
  const finish = (status: string, results: WorkflowActionResult[], errorCode: string | null, attempts: number) => withTenant(org, async (tx) => {
    const open = status === "failed" || status === "awaiting_approval";
    await tx.update(workflowRuns).set({ status, results, errorCode, attempts, finishedAt: open ? null : new Date() }).where(eq(workflowRuns.id, runId));
    if (!open) await audit(tx, systemActor(org), { action: "workflow.run_finished", objectType: "workflow", objectId: run.workflowId, details: { runId, status, version: run.version } });
  });
  if (!rule || rule.status !== "active" || !definition) {
    await finish("cancelled", [], "WORKFLOW_NOT_ACTIVE", run.attempts);
    return "cancelled";
  }
  const results: WorkflowActionResult[] = [];
  const attempts = run.attempts + 1;
  for (const [index, action] of definition.actions.entries()) {
    try {
      if (NEEDS_APPROVAL.includes(action.type)) {
        const gate = await approvalGate(org, runId, index, action, run.accountId, run.workflowId, run.version);
        if (gate.kind === "waiting") {
          results.push({ index, type: action.type, status: "skipped", detail: "Waiting for approval." });
          await finish("awaiting_approval", results, null, run.attempts);
          return "skipped";
        }
        if (gate.kind === "blocked") {
          results.push({ index, type: action.type, status: "skipped", detail: gate.detail });
          await finish("cancelled", results, gate.code, attempts);
          return "cancelled";
        }
      }
      results.push(await runAction(org, runId, index, action, run.accountId));
    } catch (error) {
      const code = error instanceof AppError ? error.code : "UNKNOWN";
      results.push({ index, type: action.type, status: "failed", detail: error instanceof AppError ? error.message.slice(0, 200) : "Unexpected error. See logs." });
      log.error("workflow action failed", { organizationId: org, workflowId: run.workflowId, runId, errorName: (error as Error).name });
      const status = attempts >= MAX_ATTEMPTS ? "dead" : "failed";
      await finish(status, results, code, attempts);
      return status;
    }
  }
  await finish("succeeded", results, null, attempts);
  return "succeeded";
}

/** Processes queued and retryable runs. Safe to call from any request or a scheduler; never throws. */
export async function drainRuns(org: string, limit = DRAIN_BATCH): Promise<{ processed: number }> {
  try {
    const ids = await withTenant(org, (tx) => tx.select({ id: workflowRuns.id }).from(workflowRuns)
      .where(and(eq(workflowRuns.organizationId, org), or(eq(workflowRuns.status, "pending"), and(eq(workflowRuns.status, "failed"), lt(workflowRuns.attempts, MAX_ATTEMPTS)))))
      .orderBy(asc(workflowRuns.createdAt)).limit(Math.min(limit, 100)));
    for (const { id } of ids) await processRun(org, id);
    return { processed: ids.length };
  } catch (error) {
    log.error("workflow drain failed", { organizationId: org, errorName: (error as Error).name });
    return { processed: 0 };
  }
}

/* ───── management ───── */

export const workflowInput = z.object({
  name: z.string().trim().min(3).max(100), description: z.string().trim().max(500).optional(), trigger: z.enum(TRIGGERS),
  definition: definitionSchema, maxRunsPerHour: z.coerce.number().int().min(1).max(200).default(20),
});

export async function createWorkflow(ctx: Ctx, input: z.infer<typeof workflowInput>) {
  authorize(ctx, "workflow:manage");
  validateForTrigger(input.trigger, input.definition);
  assertActionPermissions(ctx, input.definition);
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    await checkReferences(tx, org, input.definition);
    const [row] = await tx.insert(workflows).values({ organizationId: org, name: input.name, description: input.description, trigger: input.trigger, maxRunsPerHour: input.maxRunsPerHour, createdBy: ctx.userId }).onConflictDoNothing().returning();
    if (!row) throw conflict("A workflow with this name already exists.");
    await tx.insert(workflowVersions).values({ organizationId: org, workflowId: row.id, version: 1, definition: input.definition, note: "Initial version", createdBy: ctx.userId });
    await audit(tx, ctx, { action: "workflow.created", objectType: "workflow", objectId: row.id, details: { trigger: input.trigger } });
    return { id: row.id };
  });
}

export const versionInput = z.object({ definition: definitionSchema, note: z.string().trim().max(200).optional() });

/** Saves a new version. It does not run until it is activated, even if an earlier version is live. */
export async function saveVersion(ctx: Ctx, id: string, input: z.infer<typeof versionInput>) {
  authorize(ctx, "workflow:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [rule] = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org), eq(workflows.id, id))).for("update");
    if (!rule) throw notFound("Workflow");
    validateForTrigger(rule.trigger, input.definition);
    assertActionPermissions(ctx, input.definition);
    await checkReferences(tx, org, input.definition);
    const version = rule.latestVersion + 1;
    await tx.insert(workflowVersions).values({ organizationId: org, workflowId: id, version, definition: input.definition, note: input.note, createdBy: ctx.userId });
    await tx.update(workflows).set({ latestVersion: version, updatedAt: new Date() }).where(eq(workflows.id, id));
    await audit(tx, ctx, { action: "workflow.version_saved", objectType: "workflow", objectId: id, details: { version } });
    return { version };
  });
}

export const activateInput = z.object({ version: z.number().int().min(1).optional() });

/** Activates a version. Activating an earlier version is how a rollback is done. */
export async function activateWorkflow(ctx: Ctx, id: string, input: z.infer<typeof activateInput> = {}) {
  authorize(ctx, "workflow:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [rule] = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org), eq(workflows.id, id))).for("update");
    if (!rule) throw notFound("Workflow");
    const version = input.version ?? rule.latestVersion;
    const [v] = await tx.select({ definition: workflowVersions.definition }).from(workflowVersions).where(and(eq(workflowVersions.workflowId, id), eq(workflowVersions.version, version)));
    if (!v) throw notFound("Workflow version");
    assertActionPermissions(ctx, v.definition);
    await checkReferences(tx, org, v.definition); // re-check: an audience or member may have been removed since it was saved
    const rollback = rule.activeVersion !== null && version < rule.activeVersion;
    await tx.update(workflows).set({ status: "active", activeVersion: version, activatedBy: ctx.userId, activatedAt: new Date(), updatedAt: new Date() }).where(eq(workflows.id, id));
    await audit(tx, ctx, { action: rollback ? "workflow.rolled_back" : "workflow.activated", objectType: "workflow", objectId: id, details: { version, previous: rule.activeVersion } });
    return { status: "active" as const, version };
  });
}

export async function pauseWorkflow(ctx: Ctx, id: string) {
  authorize(ctx, "workflow:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(workflows).set({ status: "paused", updatedAt: new Date() }).where(and(eq(workflows.organizationId, ctx.organizationId), eq(workflows.id, id), eq(workflows.status, "active"))).returning({ id: workflows.id });
    if (!rows.length) throw conflict("Only an active workflow can be paused.");
    await audit(tx, ctx, { action: "workflow.paused", objectType: "workflow", objectId: id });
    return { status: "paused" as const };
  });
}

export async function listWorkflows(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => tx.select({
    id: workflows.id, name: workflows.name, description: workflows.description, trigger: workflows.trigger, status: workflows.status, latestVersion: workflows.latestVersion,
    activeVersion: workflows.activeVersion, maxRunsPerHour: workflows.maxRunsPerHour, activatedAt: workflows.activatedAt,
    runs7d: sql<number>`(select count(*)::int from workflow_runs r where r.workflow_id = workflows.id and r.created_at > now() - interval '7 days')`,
    failing: sql<number>`(select count(*)::int from workflow_runs r where r.workflow_id = workflows.id and r.status in ('failed','dead'))`,
  }).from(workflows).where(eq(workflows.organizationId, ctx.organizationId)).orderBy(asc(workflows.name)).limit(200));
}

export async function getWorkflow(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [rule] = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org), eq(workflows.id, id)));
    if (!rule) throw notFound("Workflow");
    const versions = await tx.select().from(workflowVersions).where(eq(workflowVersions.workflowId, id)).orderBy(desc(workflowVersions.version)).limit(50);
    return { workflow: rule, versions };
  });
}

export const dryRunInput = z.object({
  accountId: z.uuid(), version: z.number().int().min(1).optional(), signalType: z.string().trim().max(60).optional(), confidence: z.number().min(0).max(1).optional(),
  topicId: z.uuid().optional(), score: z.number().int().min(0).max(100).optional(), trend: z.enum(["new", "rising", "stable", "declining"]).optional(),
  fromStatus: z.enum(accountStatusEnum.enumValues).optional(), toStatus: z.enum(accountStatusEnum.enumValues).optional(),
});

/** Evaluates a version against a hypothetical event for a real account. Writes nothing and runs no action. */
export async function dryRun(ctx: Ctx, id: string, input: z.infer<typeof dryRunInput>) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [rule] = await tx.select().from(workflows).where(and(eq(workflows.organizationId, org), eq(workflows.id, id)));
    if (!rule) throw notFound("Workflow");
    const version = input.version ?? rule.activeVersion ?? rule.latestVersion;
    const [v] = await tx.select({ definition: workflowVersions.definition }).from(workflowVersions).where(and(eq(workflowVersions.workflowId, id), eq(workflowVersions.version, version)));
    if (!v) throw notFound("Workflow version");
    const facts = await loadFacts(tx, org, input.accountId);
    if (!facts) throw notFound("Account");
    const event: WorkflowEvent = { trigger: rule.trigger, accountId: input.accountId, refId: "dry-run", summary: "Dry run", signalType: input.signalType, confidence: input.confidence, topicId: input.topicId, score: input.score, trend: input.trend, fromStatus: input.fromStatus, toStatus: input.toStatus };
    const result = evaluate(v.definition, event, facts);
    return { version, ...result, wouldRun: result.matched ? v.definition.actions.map(describeAction) : [], note: "Dry run only. Nothing was changed." };
  });
}

export const runsQuery = z.object({ workflowId: z.uuid().optional(), status: z.enum(["pending", "awaiting_approval", "succeeded", "failed", "dead", "rate_limited", "cancelled"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

export async function listRuns(ctx: Ctx, query: z.infer<typeof runsQuery>) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const where = [eq(workflowRuns.organizationId, ctx.organizationId)];
    if (query.workflowId) where.push(eq(workflowRuns.workflowId, query.workflowId));
    if (query.status) where.push(eq(workflowRuns.status, query.status));
    return tx.select({
      id: workflowRuns.id, workflowId: workflowRuns.workflowId, workflowName: workflows.name, version: workflowRuns.version, accountId: workflowRuns.accountId, accountName: accounts.legalName,
      status: workflowRuns.status, attempts: workflowRuns.attempts, errorCode: workflowRuns.errorCode, event: workflowRuns.event, results: workflowRuns.results, createdAt: workflowRuns.createdAt, finishedAt: workflowRuns.finishedAt,
    }).from(workflowRuns).innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId)).innerJoin(accounts, eq(accounts.id, workflowRuns.accountId))
      .where(and(...where)).orderBy(desc(workflowRuns.createdAt)).limit(query.limit);
  });
}

/** Re-queues a failed or dead-lettered run once an operator has fixed the cause. */
export async function retryRun(ctx: Ctx, runId: string) {
  authorize(ctx, "workflow:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(workflowRuns).set({ status: "pending", attempts: 0, errorCode: null, finishedAt: null })
      .where(and(eq(workflowRuns.organizationId, ctx.organizationId), eq(workflowRuns.id, runId), inArray(workflowRuns.status, ["failed", "dead"]))).returning({ id: workflowRuns.id, workflowId: workflowRuns.workflowId });
    if (!rows.length) throw conflict("Only failed or dead-lettered runs can be retried.");
    await audit(tx, ctx, { action: "workflow.run_retried", objectType: "workflow", objectId: rows[0]!.workflowId, details: { runId } });
  });
  return drainRuns(ctx.organizationId, 5);
}

export async function processQueue(ctx: Ctx) {
  authorize(ctx, "workflow:manage");
  return drainRuns(ctx.organizationId);
}

export const tasksQuery = z.object({ status: z.enum(["open", "done"]).default("open"), limit: z.coerce.number().int().min(1).max(100).default(50) });

export async function listTasks(ctx: Ctx, query: z.infer<typeof tasksQuery>) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => (await tx.select({
    id: workflowTasks.id, title: workflowTasks.title, body: workflowTasks.body, status: workflowTasks.status, accountId: workflowTasks.accountId, accountName: accounts.legalName,
    assigneeUserId: workflowTasks.assigneeUserId, createdAt: workflowTasks.createdAt, completedAt: workflowTasks.completedAt,
  }).from(workflowTasks).innerJoin(accounts, eq(accounts.id, workflowTasks.accountId))
    .where(and(eq(workflowTasks.organizationId, ctx.organizationId), eq(workflowTasks.status, query.status))).orderBy(desc(workflowTasks.createdAt)).limit(query.limit))
    .map(({ assigneeUserId, ...t }) => ({ ...t, assignment: assigneeUserId === null ? "unassigned" as const : assigneeUserId === ctx.userId ? "you" as const : "teammate" as const })));
}

export async function completeTask(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  await withTenant(ctx.organizationId, async (tx) => {
    const [t] = await tx.select().from(workflowTasks).where(and(eq(workflowTasks.organizationId, ctx.organizationId), eq(workflowTasks.id, id))).for("update");
    if (!t) throw notFound("Task");
    if (t.assigneeUserId && t.assigneeUserId !== ctx.userId && !can(ctx.role, "workflow:manage")) throw new AppError("FORBIDDEN", "This task is assigned to someone else.");
    await tx.update(workflowTasks).set({ status: "done", completedAt: new Date(), completedBy: ctx.userId }).where(eq(workflowTasks.id, id));
  });
}

/** Active members a workflow may assign work to. Names only; no email addresses. */
export async function listAssignableUsers(ctx: Ctx) {
  authorize(ctx, "workflow:manage");
  return withTenant(ctx.organizationId, (tx) => tx.select({ userId: users.id, name: users.displayName }).from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.organizationId, ctx.organizationId), eq(memberships.status, "active"))).orderBy(asc(users.displayName)).limit(200));
}
