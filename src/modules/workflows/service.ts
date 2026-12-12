import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accounts, accountStatusEnum, audienceLists, memberships, scoreSnapshots, users, workflowRuns, workflows, workflowTasks, workflowVersions,
  type WorkflowAction, type WorkflowActionResult, type WorkflowDefinition, type WorkflowEvent, type WorkflowTrigger,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { AppError, conflict, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { addAccountsFromWorkflow } from "@/modules/audiences/service";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";

/**
 * Rule-based automation. A workflow is a trigger, deterministic conditions and a short list of internal actions.
 * No action here sends external communication, calls an outside URL or changes CRM data; those need their own
 * approval design and are intentionally not part of this module. Models never evaluate conditions.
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
]);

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
    case "enrich_contacts": {
      const { launch } = await import("@/workflows/launch"); // dynamic: avoids an import cycle through the research workflow
      await launch(org, { name: "enrichAccount", args: [accountId] }, { idempotencyKey: `wf:${runId}:${index}`, parentObjectType: "account", parentObjectId: accountId, inputSummary: { accountId, workflowRunId: runId } });
      return done("Contact enrichment started.");
    }
  }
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
    await tx.update(workflowRuns).set({ status, results, errorCode, attempts, finishedAt: status === "failed" ? null : new Date() }).where(eq(workflowRuns.id, runId));
    if (status !== "failed") await audit(tx, systemActor(org), { action: "workflow.run_finished", objectType: "workflow", objectId: run.workflowId, details: { runId, status, version: run.version } });
  });
  if (!rule || rule.status !== "active" || !definition) {
    await finish("cancelled", [], "WORKFLOW_NOT_ACTIVE", run.attempts);
    return "cancelled";
  }
  const results: WorkflowActionResult[] = [];
  const attempts = run.attempts + 1;
  for (const [index, action] of definition.actions.entries()) {
    try {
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

export const runsQuery = z.object({ workflowId: z.uuid().optional(), status: z.enum(["pending", "succeeded", "failed", "dead", "rate_limited", "cancelled"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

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
