import { and, desc, eq, inArray, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { agentRuns, authEvents, authVerification, chatSessions, enrichmentAttempts, intentObservations, organizations, passwordResetTokens, rateLimitBuckets, retentionPolicies, retentionRuns, webhookEvents, workflowRuns } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { AppError, conflict, invalid } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * Retention automation. Rules that keep it safe:
 *  - Nothing is deleted unless an administrator enabled that data class. Every class has a minimum age.
 *  - A legal hold blocks every deletion (manual and scheduled) until an owner releases it.
 *  - Every run, including previews, is recorded with counts only (never content), and real runs are audited.
 *  - Deletion is bounded per run, so a large backlog is cleared over several scheduled runs.
 *  - The audit log, suppression list and consent records are never purged by this feature.
 */
const BATCH = 1_000;
const MAX_BATCHES = 10;

type Spec = {
  label: string; description: string; minDays: number; defaultDays: number;
  /** Table, id column and the condition selecting expired rows. */
  table: PgTable; id: PgColumn; org: PgColumn; expired: (cutoff: Date, now: Date) => SQL | undefined;
};

export const DATA_CLASSES = {
  workflow_runs: {
    label: "Workflow runs", description: "Finished automation runs and their tasks. Runs that still have an open task are kept.", minDays: 90, defaultDays: 365,
    table: workflowRuns, id: workflowRuns.id, org: workflowRuns.organizationId,
    expired: (cutoff) => and(inArray(workflowRuns.status, ["succeeded", "cancelled", "dead"]), lt(workflowRuns.createdAt, cutoff), sql`not exists (select 1 from workflow_tasks t where t.run_id = workflow_runs.id and t.status = 'open')`),
  },
  enrichment_attempts: {
    label: "Enrichment attempt log", description: "Per-provider enrichment attempts, costs and latencies. Contacts already merged are unaffected.", minDays: 90, defaultDays: 365,
    table: enrichmentAttempts, id: enrichmentAttempts.id, org: enrichmentAttempts.organizationId, expired: (cutoff) => lt(enrichmentAttempts.startedAt, cutoff),
  },
  agent_runs: {
    label: "Agent runs", description: "Finished agent runs with redacted summaries and their steps. Queued, running and waiting runs are kept.", minDays: 90, defaultDays: 365,
    table: agentRuns, id: agentRuns.id, org: agentRuns.organizationId, expired: (cutoff) => and(notInArray(agentRuns.status, ["queued", "running", "waiting_approval"]), lt(agentRuns.createdAt, cutoff)),
  },
  intent_observations: {
    label: "Intent observations", description: "Topic-level intent readings. Older readings stop contributing to trends, which look back 90 days.", minDays: 180, defaultDays: 365,
    table: intentObservations, id: intentObservations.id, org: intentObservations.organizationId, expired: (cutoff) => lt(intentObservations.observedAt, cutoff),
  },
  chat_sessions: {
    label: "Website chat sessions", description: "Visitor chat transcripts, which can contain personal data. Sessions past their own expiry date are removed too.", minDays: 30, defaultDays: 90,
    table: chatSessions, id: chatSessions.id, org: chatSessions.organizationId, expired: (cutoff, now) => or(lt(chatSessions.createdAt, cutoff), lt(chatSessions.retentionExpiresAt, now)),
  },
} satisfies Record<string, Spec>;
export type DataClass = keyof typeof DATA_CLASSES;
export const DATA_CLASS_IDS = Object.keys(DATA_CLASSES) as DataClass[];

export type RunResult = { dataClass: string; days: number; matched: number; deleted: number };

export async function getRetention(ctx: Ctx) {
  authorize(ctx, "settings:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId);
    const rows = await tx.select().from(retentionPolicies).where(eq(retentionPolicies.organizationId, ctx.organizationId));
    const runs = await tx.select().from(retentionRuns).where(eq(retentionRuns.organizationId, ctx.organizationId)).orderBy(desc(retentionRuns.startedAt)).limit(10);
    return {
      legalHold: org.settings.legalHold ?? null, replyRetentionDays: org.settings.replyRetentionDays,
      classes: DATA_CLASS_IDS.map((id) => {
        const s = DATA_CLASSES[id], p = rows.find((r) => r.dataClass === id);
        return { id, label: s.label, description: s.description, minDays: s.minDays, days: p?.days ?? s.defaultDays, enabled: p?.enabled ?? false, updatedAt: p?.updatedAt ?? null };
      }),
      runs: runs.map((r) => ({ id: r.id, trigger: r.trigger, dryRun: r.dryRun, status: r.status, results: r.results, startedAt: r.startedAt })),
    };
  });
}

export const policyInput = z.object({
  dataClass: z.enum(DATA_CLASS_IDS as [DataClass, ...DataClass[]]), days: z.coerce.number().int().min(30).max(3650), enabled: z.boolean(), reason: z.string().trim().min(3, "Give a reason").max(500),
});

export async function setPolicy(ctx: Ctx, input: z.infer<typeof policyInput>): Promise<void> {
  authorize(ctx, "settings:manage");
  const spec = DATA_CLASSES[input.dataClass];
  if (input.days < spec.minDays) throw invalid(`${spec.label} must be kept for at least ${spec.minDays} days.`);
  await withTenant(ctx.organizationId, async (tx) => {
    await tx.insert(retentionPolicies).values({ organizationId: ctx.organizationId, dataClass: input.dataClass, days: input.days, enabled: input.enabled, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [retentionPolicies.organizationId, retentionPolicies.dataClass], set: { days: input.days, enabled: input.enabled, updatedBy: ctx.userId, updatedAt: new Date() } });
    await audit(tx, ctx, { action: "retention.policy_changed", objectType: "retention_policy", reason: input.reason, details: { dataClass: input.dataClass, days: input.days, enabled: input.enabled } });
  });
}

export const holdInput = z.object({ on: z.boolean(), reason: z.string().trim().min(3, "Give a reason").max(500) });

/** Placing a hold is open to settings managers because it only protects data. Only an owner can release one. */
export async function setLegalHold(ctx: Ctx, input: z.infer<typeof holdInput>): Promise<void> {
  authorize(ctx, "settings:manage");
  if (!input.on && ctx.role !== "owner") throw new AppError("FORBIDDEN", "Only an owner can release a legal hold.");
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    if (input.on === Boolean(org.settings.legalHold)) throw conflict(input.on ? "A legal hold is already in place." : "There is no legal hold to release.");
    const { legalHold: _previous, ...rest } = org.settings;
    await tx.update(organizations).set({ settings: input.on ? { ...rest, legalHold: { reason: input.reason, since: new Date().toISOString() } } : rest }).where(eq(organizations.id, ctx.organizationId));
    await audit(tx, ctx, { action: input.on ? "retention.legal_hold_placed" : "retention.legal_hold_released", objectType: "organization", objectId: ctx.organizationId, reason: input.reason });
  });
}

export const runInput = z.object({ dryRun: z.boolean().default(true), reason: z.string().trim().max(500).optional() });

async function purgeClass(tx: Tx, org: string, id: DataClass, days: number, dryRun: boolean, now: Date): Promise<RunResult> {
  const s: Spec = DATA_CLASSES[id];
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const where = and(eq(s.org, org), s.expired(cutoff, now));
  const [m] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.table).where(where);
  const matched = m?.n ?? 0;
  let deleted = 0;
  if (!dryRun) {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const rows = await tx.delete(s.table).where(and(eq(s.org, org), inArray(s.id, tx.select({ id: s.id }).from(s.table).where(where).limit(BATCH)))).returning({ id: s.id });
      deleted += rows.length;
      if (rows.length < BATCH) break;
    }
  }
  return { dataClass: id, days, matched, deleted };
}

/**
 * Applies enabled policies. A preview (dryRun) reports what would go and changes nothing. With a legal hold in place a real run does nothing and says so.
 * `actor` is a user for manual runs and null for the scheduled run.
 */
export async function runRetention(organizationId: string, actor: Ctx | null, input: z.infer<typeof runInput>, now = new Date()) {
  if (actor) {
    authorize(actor, "settings:manage");
    if (!input.dryRun && !input.reason) throw invalid("Give a reason for deleting data.");
  }
  const trigger = actor ? "manual" : "scheduled";
  const dryRun = actor ? input.dryRun : false;
  const who = actor ?? { organizationId, requestId: "retention", actorType: "system" as const };
  const { held, policies } = await withTenant(organizationId, async (tx) => ({
    held: Boolean((await readSettings(tx, organizationId)).settings.legalHold),
    policies: await tx.select().from(retentionPolicies).where(and(eq(retentionPolicies.organizationId, organizationId), eq(retentionPolicies.enabled, true))),
  }));
  const results: RunResult[] = [];
  let status = "completed";
  if (held && !dryRun) status = "blocked_by_legal_hold";
  else {
    for (const p of policies) {
      if (!(p.dataClass in DATA_CLASSES)) continue;
      results.push(await withTenant(organizationId, (tx) => purgeClass(tx, organizationId, p.dataClass as DataClass, p.days, dryRun, now)));
    }
  }
  const anything = results.some((r) => r.deleted > 0 || r.matched > 0);
  await withTenant(organizationId, async (tx) => {
    // Scheduled runs that had nothing to do and nothing to report are not recorded, to keep the history readable.
    if (!actor && !held && !anything) return;
    await tx.insert(retentionRuns).values({ organizationId, trigger, dryRun, status, results, requestedBy: actor?.userId ?? null });
    if (!dryRun) await audit(tx, who, { action: status === "completed" ? "retention.purged" : "retention.blocked", objectType: "retention_run", reason: input.reason, outcome: status === "completed" ? "success" : "blocked", details: { trigger, results } });
  });
  return { status, dryRun, results };
}

/** Non-tenant housekeeping with fixed windows: expired sign-in state, used reset tokens, stale rate-limit counters and old webhook dedupe records. */
export async function cleanTechnicalData(now = new Date()): Promise<{ authVerifications: number; resetTokens: number; rateLimitBuckets: number; webhookEvents: number }> {
  const db = systemDb();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const a = await db.delete(authVerification).where(lt(authVerification.expiresAt, now)).returning({ id: authVerification.id });
  const r = await db.delete(passwordResetTokens).where(lt(passwordResetTokens.expiresAt, ago(30))).returning({ id: passwordResetTokens.id });
  const b = await db.delete(rateLimitBuckets).where(lt(rateLimitBuckets.windowStart, ago(2))).returning({ key: rateLimitBuckets.key });
  const w = await db.delete(webhookEvents).where(lt(webhookEvents.createdAt, ago(90))).returning({ id: webhookEvents.id });
  await db.delete(authEvents).where(lt(authEvents.at, ago(180))); // sign-in events are kept for 180 days
  log.info("technical cleanup", { authVerifications: a.length, resetTokens: r.length, rateLimitBuckets: b.length, webhookEvents: w.length });
  return { authVerifications: a.length, resetTokens: r.length, rateLimitBuckets: b.length, webhookEvents: w.length };
}
