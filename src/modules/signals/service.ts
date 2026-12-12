import { and, desc, eq, inArray, lte, type SQL } from "drizzle-orm";
import { dispatchEvent, drainRuns } from "@/modules/workflows/service";
import { z } from "zod";
import { accounts, auditLogs, serviceOfferings, signalEvidence, signals, signalStatusEnum, users } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { hashObject } from "@/lib/crypto";
import { invalid, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { scoreAccount } from "@/modules/scoring/service";

export const SIGNAL_TYPES = ["hiring", "expansion", "funding", "technology_modernization", "cloud_migration", "procurement_rfp", "leadership_change", "market_entry", "transformation_announcement"] as const;
export const SIGNAL_TTL_DAYS: Record<(typeof SIGNAL_TYPES)[number], number> = { hiring: 90, expansion: 180, funding: 180, technology_modernization: 180, cloud_migration: 180, procurement_rfp: 60, leadership_change: 120, market_entry: 180, transformation_announcement: 180 };

export type EvidenceInput = { sourceType: string; sourceName: string; sourceUrl?: string; publishedAt?: Date; shortSummary: string; confidence: number; usageNote?: string };
export type SignalDraft = {
  accountId: string; signalType: (typeof SIGNAL_TYPES)[number]; title: string; neutralSummary: string; opportunityHypothesis?: string | null;
  eventDate?: Date; confidence: number; strength: number; relevantServiceIds: string[]; evidence: EvidenceInput[];
};

/** Stores a signal for review. The same source event is only ever recorded once. */
export async function ingestSignal(tx: Tx, organizationId: string, draft: SignalDraft, now = new Date()): Promise<{ id: string; created: boolean }> {
  if (!draft.evidence.length) throw invalid("A signal requires source evidence.");
  const fingerprint = hashObject([draft.accountId, draft.signalType, draft.evidence.map((e) => e.sourceUrl ?? e.shortSummary).sort()]);
  const base = draft.eventDate ?? now;
  const expiresAt = new Date(base.getTime() + SIGNAL_TTL_DAYS[draft.signalType] * 86_400_000);
  const { evidence, ...fields } = draft;
  const [row] = await tx.insert(signals).values({ ...fields, organizationId, detectedAt: now, expiresAt, status: expiresAt <= now ? "expired" : "pending_review", sourceFingerprint: fingerprint })
    .onConflictDoNothing().returning({ id: signals.id });
  if (!row) {
    const [existing] = await tx.select({ id: signals.id }).from(signals).where(and(eq(signals.organizationId, organizationId), eq(signals.sourceFingerprint, fingerprint)));
    return { id: existing!.id, created: false };
  }
  await tx.insert(signalEvidence).values(evidence.map((e) => ({ ...e, organizationId, signalId: row.id })));
  return { id: row.id, created: true };
}

export const manualSignalInput = z.object({
  accountId: z.uuid(), signalType: z.enum(SIGNAL_TYPES), title: z.string().trim().min(5).max(200), neutralSummary: z.string().trim().min(10).max(1000),
  opportunityHypothesis: z.string().trim().max(500).optional(), sourceName: z.string().trim().min(2).max(120),
  sourceUrl: z.url({ protocol: /^https?$/ }).max(500), publishedAt: z.coerce.date().max(new Date(Date.now() + 366 * 86_400_000)),
  relevantServiceIds: z.array(z.uuid()).min(1).max(10),
});

export async function addSignal(ctx: Ctx, input: z.infer<typeof manualSignalInput>) {
  authorize(ctx, "account:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [account] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, input.accountId)));
    if (!account) throw notFound("Account");
    const { sourceName, sourceUrl, publishedAt, ...rest } = input;
    const result = await ingestSignal(tx, ctx.organizationId, { ...rest, eventDate: publishedAt, confidence: 0.6, strength: 0.6, evidence: [{ sourceType: "user_upload", sourceName, sourceUrl, publishedAt, shortSummary: input.neutralSummary, confidence: 0.6 }] });
    await audit(tx, ctx, { action: "signal.added", objectType: "signal", objectId: result.id });
    return result;
  });
}

export async function expireSignals(tx: Tx, organizationId: string, now = new Date()): Promise<number> {
  const rows = await tx.update(signals).set({ status: "expired" })
    .where(and(eq(signals.organizationId, organizationId), inArray(signals.status, ["pending_review", "accepted"]), lte(signals.expiresAt, now)))
    .returning({ accountId: signals.accountId });
  for (const accountId of new Set(rows.map((r) => r.accountId))) await scoreAccount(tx, organizationId, accountId, now);
  return rows.length;
}

export const signalQuery = z.object({ status: z.enum(signalStatusEnum.enumValues).optional(), type: z.enum(SIGNAL_TYPES).optional(), page: z.coerce.number().int().min(1).max(1000).default(1) });

export async function listSignals(ctx: Ctx, query: z.infer<typeof signalQuery>) {
  authorize(ctx, "data:read");
  const size = 25;
  return withTenant(ctx.organizationId, async (tx) => {
    const where: SQL[] = [eq(signals.organizationId, ctx.organizationId)];
    if (query.status) where.push(eq(signals.status, query.status));
    if (query.type) where.push(eq(signals.signalType, query.type));
    const rows = await tx.select({ signal: signals, accountName: accounts.legalName, countryCode: accounts.countryCode, industry: accounts.industry }).from(signals)
      .innerJoin(accounts, eq(accounts.id, signals.accountId)).where(and(...where)).orderBy(desc(signals.eventDate), desc(signals.id)).limit(size + 1).offset((query.page - 1) * size);
    return { rows: rows.slice(0, size), hasMore: rows.length > size };
  });
}

export async function getSignal(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [row] = await tx.select({ signal: signals, accountName: accounts.legalName }).from(signals).innerJoin(accounts, eq(accounts.id, signals.accountId))
      .where(and(eq(signals.organizationId, org), eq(signals.id, id)));
    if (!row) throw notFound("Signal");
    const evidence = await tx.select().from(signalEvidence).where(and(eq(signalEvidence.organizationId, org), eq(signalEvidence.signalId, id)));
    const services = row.signal.relevantServiceIds.length
      ? await tx.select({ name: serviceOfferings.name }).from(serviceOfferings).where(and(eq(serviceOfferings.organizationId, org), inArray(serviceOfferings.id, row.signal.relevantServiceIds)))
      : [];
    const history = await tx.select({ action: auditLogs.action, reason: auditLogs.reason, at: auditLogs.createdAt, actor: users.displayName }).from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorUserId)).where(and(eq(auditLogs.organizationId, org), eq(auditLogs.objectId, id))).orderBy(desc(auditLogs.createdAt));
    return { ...row, evidence, services: services.map((s) => s.name), history };
  });
}

export const reviewInput = z.object({ decision: z.enum(["accepted", "rejected", "dismissed", "disputed"]), reason: z.string().trim().min(3).max(500) });

export async function reviewSignal(ctx: Ctx, id: string, input: z.infer<typeof reviewInput>): Promise<void> {
  authorize(ctx, "signal:review");
  await withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [signal] = await tx.select().from(signals).where(and(eq(signals.organizationId, org), eq(signals.id, id))).for("update");
    if (!signal) throw notFound("Signal");
    if (input.decision === "accepted") {
      if (signal.expiresAt <= new Date()) throw invalid("Expired signals cannot be accepted.");
      const [evidence] = await tx.select({ id: signalEvidence.id }).from(signalEvidence).where(eq(signalEvidence.signalId, id)).limit(1);
      if (!evidence) throw invalid("A signal without evidence cannot be accepted.");
    }
    await tx.update(signals).set({ status: input.decision, reviewedBy: ctx.userId, reviewedAt: new Date(), reviewReason: input.reason }).where(eq(signals.id, id));
    await scoreAccount(tx, org, signal.accountId);
    await audit(tx, ctx, { action: `signal.${input.decision}`, objectType: "signal", objectId: id, reason: input.reason });
    if (input.decision === "accepted") {
      await dispatchEvent(tx, org, { trigger: "signal_accepted", accountId: signal.accountId, refId: id, summary: signal.title, signalType: signal.signalType, confidence: signal.confidence });
    }
  });
  await drainRuns(ctx.organizationId); // after commit; failures are recorded on the run and never undo the review
}

/** Signals for one account with their source evidence, newest first. Bounded. */
export async function listAccountSignals(ctx: Ctx, accountId: string, limit = 25) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [account] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId)));
    if (!account) throw notFound("Account");
    const rows = await tx.select().from(signals).where(and(eq(signals.organizationId, org), eq(signals.accountId, accountId))).orderBy(desc(signals.detectedAt)).limit(Math.min(limit, 50));
    const evidence = rows.length ? await tx.select().from(signalEvidence).where(and(eq(signalEvidence.organizationId, org), inArray(signalEvidence.signalId, rows.map((r) => r.id)))) : [];
    return rows.map((s) => ({
      id: s.id, type: s.signalType, title: s.title, summary: s.neutralSummary, status: s.status, eventDate: s.eventDate, detectedAt: s.detectedAt, expiresAt: s.expiresAt, confidence: s.confidence,
      evidence: evidence.filter((e) => e.signalId === s.id).map((e) => ({ sourceType: e.sourceType, sourceName: e.sourceName, sourceUrl: e.sourceUrl, publishedAt: e.publishedAt, retrievedAt: e.retrievedAt, confidence: e.confidence })),
    }));
  });
}
