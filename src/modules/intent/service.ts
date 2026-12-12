import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, intentObservations, intentTopics } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { hashObject } from "@/lib/crypto";
import { conflict, notFound } from "@/lib/errors";
import { normalizeDomain } from "@/modules/accounts/normalize";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { dispatchEvent, drainRuns } from "@/modules/workflows/service";

/**
 * Intent here is only ever *recorded* from a named source (licensed provider, the customer's own first-party
 * activity, or an operator import). Nothing in this module infers or fabricates intent.
 */
export const INTENT_SOURCE_TYPES = ["licensed_provider", "first_party", "manual_import"] as const;
export const TREND_DELTA = 10;
export type Trend = "new" | "rising" | "stable" | "declining";

export const topicInput = z.object({
  name: z.string().trim().min(2).max(120), description: z.string().trim().max(500).optional(),
  keywords: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
});

/** Pure: trend from the latest score and the score from the previous observation, if any. */
export function computeTrend(current: number, prior: number | null): Trend {
  if (prior === null) return "new";
  if (current - prior >= TREND_DELTA) return "rising";
  if (prior - current >= TREND_DELTA) return "declining";
  return "stable";
}

export async function createTopic(ctx: Ctx, input: z.infer<typeof topicInput>) {
  authorize(ctx, "intent:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(intentTopics).values({ organizationId: ctx.organizationId, createdBy: ctx.userId, ...input }).onConflictDoNothing().returning();
    if (!row) throw conflict("A topic with this name already exists.");
    await audit(tx, ctx, { action: "intent_topic.created", objectType: "intent_topic", objectId: row.id });
    return row;
  });
}

export async function listTopics(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) => tx.select({
    id: intentTopics.id, name: intentTopics.name, description: intentTopics.description, keywords: intentTopics.keywords, status: intentTopics.status,
    observations: sql<number>`(select count(*)::int from intent_observations o where o.topic_id = ${intentTopics.id})`,
    lastObservedAt: sql<Date | null>`(select max(o.observed_at) from intent_observations o where o.topic_id = ${intentTopics.id})`,
  }).from(intentTopics).where(eq(intentTopics.organizationId, ctx.organizationId)).orderBy(intentTopics.name));
}

const observationRow = z.object({
  accountId: z.uuid().optional(), domain: z.string().trim().max(200).optional(),
  score: z.coerce.number().int().min(0).max(100), observedAt: z.coerce.date(),
  sourceType: z.enum(INTENT_SOURCE_TYPES), sourceName: z.string().trim().min(2).max(120), sourceUrl: z.url({ protocol: /^https?$/ }).max(500).optional(),
}).refine((r) => r.accountId || r.domain, { message: "Provide accountId or domain." });
export const observationsInput = z.object({ topicId: z.uuid(), observations: z.array(observationRow).min(1).max(500) });

export async function recordObservations(ctx: Ctx, input: z.infer<typeof observationsInput>) {
  authorize(ctx, "intent:write");
  const now = new Date();
  const report = await withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [topic] = await tx.select({ id: intentTopics.id }).from(intentTopics).where(and(eq(intentTopics.organizationId, org), eq(intentTopics.id, input.topicId)));
    if (!topic) throw notFound("Topic");
    const domains = [...new Set(input.observations.flatMap((o) => (o.domain ? [normalizeDomain(o.domain)] : [])).filter((d): d is string => Boolean(d)))];
    const byDomain = new Map<string, string>();
    if (domains.length) for (const a of await tx.select({ id: accounts.id, d: accounts.primaryDomain }).from(accounts).where(and(eq(accounts.organizationId, org), isNull(accounts.deletedAt), inArray(accounts.primaryDomain, domains)))) byDomain.set(a.d!, a.id);
    const ids = [...new Set(input.observations.flatMap((o) => (o.accountId ? [o.accountId] : [])))];
    const known = new Set(ids.length ? (await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, org), isNull(accounts.deletedAt), inArray(accounts.id, ids)))).map((a) => a.id) : []);

    const report = { recorded: 0, duplicates: 0, unresolved: [] as { index: number; reason: string }[] };
    for (const [index, o] of input.observations.entries()) {
      const accountId = o.accountId ?? byDomain.get(normalizeDomain(o.domain) ?? "");
      if (!accountId || (o.accountId && !known.has(o.accountId))) { report.unresolved.push({ index, reason: "No matching account in this workspace." }); continue; }
      if (o.observedAt.getTime() > now.getTime() + 300_000) { report.unresolved.push({ index, reason: "observedAt is in the future." }); continue; }
      const dedupeKey = hashObject([input.topicId, accountId, o.sourceName, o.observedAt.toISOString()]);
      const [row] = await tx.insert(intentObservations).values({
        organizationId: org, topicId: input.topicId, accountId, score: o.score, sourceType: o.sourceType, sourceName: o.sourceName,
        sourceUrl: o.sourceUrl, observedAt: o.observedAt, dedupeKey, recordedBy: ctx.userId,
      }).onConflictDoNothing().returning({ id: intentObservations.id });
      if (row) {
        report.recorded++;
        // Only the newest observation can change the trend; late back-fills must not fire rules.
        const recent = await tx.select({ id: intentObservations.id, score: intentObservations.score }).from(intentObservations)
          .where(and(eq(intentObservations.organizationId, org), eq(intentObservations.topicId, input.topicId), eq(intentObservations.accountId, accountId)))
          .orderBy(desc(intentObservations.observedAt), desc(intentObservations.ingestedAt)).limit(2);
        if (recent[0]?.id === row.id) {
          const trend = computeTrend(o.score, recent[1]?.score ?? null);
          if (trend === "new" || trend === "rising") await dispatchEvent(tx, org, { trigger: "intent_trend", accountId, refId: row.id, summary: `Intent ${trend} on topic`, topicId: input.topicId, score: o.score, trend });
        }
      } else report.duplicates++;
    }
    await audit(tx, ctx, { action: "intent.observations_recorded", objectType: "intent_topic", objectId: input.topicId, details: { recorded: report.recorded, duplicates: report.duplicates, unresolved: report.unresolved.length } });
    return report;
  });
  await drainRuns(ctx.organizationId);
  return report;
}

export const topicAccountsQuery = z.object({
  lookbackDays: z.coerce.number().int().min(1).max(365).default(30), minScore: z.coerce.number().int().min(0).max(100).default(0),
  trend: z.enum(["new", "rising", "stable", "declining"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Latest observation per account for a topic inside the lookback window, with the prior score for the trend. */
export async function listTopicAccounts(ctx: Ctx, topicId: string, query: z.infer<typeof topicAccountsQuery>) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [topic] = await tx.select().from(intentTopics).where(and(eq(intentTopics.organizationId, org), eq(intentTopics.id, topicId)));
    if (!topic) throw notFound("Topic");
    const since = new Date(Date.now() - query.lookbackDays * 86_400_000);
    // Bounded: newest 5000 observations are enough to find the latest two per account.
    const rows = await tx.select({
      accountId: intentObservations.accountId, name: accounts.legalName, domain: accounts.primaryDomain, score: intentObservations.score,
      observedAt: intentObservations.observedAt, sourceType: intentObservations.sourceType, sourceName: intentObservations.sourceName, sourceUrl: intentObservations.sourceUrl,
    }).from(intentObservations).innerJoin(accounts, eq(accounts.id, intentObservations.accountId))
      .where(and(eq(intentObservations.organizationId, org), eq(intentObservations.topicId, topicId), isNull(accounts.deletedAt)))
      .orderBy(desc(intentObservations.observedAt)).limit(5000);
    const seen = new Map<string, typeof rows>();
    for (const r of rows) seen.set(r.accountId, [...(seen.get(r.accountId) ?? []), r].slice(0, 2));
    const results = [...seen.values()].flatMap(([latest, previous]) => {
      if (!latest || latest.observedAt < since || latest.score < query.minScore) return [];
      const trend = computeTrend(latest.score, previous?.score ?? null);
      return query.trend && query.trend !== trend ? [] : [{ ...latest, priorScore: previous?.score ?? null, trend }];
    }).sort((a, b) => b.score - a.score || a.accountId.localeCompare(b.accountId)).slice(0, query.limit);
    return { topic: { id: topic.id, name: topic.name }, lookbackDays: query.lookbackDays, results };
  });
}

export async function getAccountIntent(ctx: Ctx, accountId: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const rows = await tx.select({
      topicId: intentObservations.topicId, topic: intentTopics.name, score: intentObservations.score, observedAt: intentObservations.observedAt,
      sourceType: intentObservations.sourceType, sourceName: intentObservations.sourceName, sourceUrl: intentObservations.sourceUrl,
    }).from(intentObservations).innerJoin(intentTopics, eq(intentTopics.id, intentObservations.topicId))
      .where(and(eq(intentObservations.organizationId, org), eq(intentObservations.accountId, accountId), gte(intentObservations.observedAt, new Date(Date.now() - 365 * 86_400_000))))
      .orderBy(desc(intentObservations.observedAt)).limit(500);
    const byTopic = new Map<string, typeof rows>();
    for (const r of rows) byTopic.set(r.topicId, [...(byTopic.get(r.topicId) ?? []), r].slice(0, 2));
    return [...byTopic.values()].map(([latest, previous]) => ({ ...latest!, priorScore: previous?.score ?? null, trend: computeTrend(latest!.score, previous?.score ?? null) }));
  });
}
