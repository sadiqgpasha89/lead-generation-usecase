import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { accounts, accountSources, enrichmentAttempts, enrichmentWaterfall } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AppError, invalid, notFound } from "@/lib/errors";
import { CircuitBreaker, withRetry } from "@/lib/resilience";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { getFirmographicProviders, type FirmographicProvider } from "@/modules/integrations/providers";
import { scoreAccount } from "@/modules/scoring/service";
import { allowance, MICRO } from "./budget";
import { mergeWithConfig, type AttemptStatus, type ProviderStep } from "./service";

/**
 * Firmographic waterfall: fills company attributes that are still empty (industry, size band, country, technologies) from the
 * organization's ordered providers, stopping once nothing is missing or the budget is spent. Survivorship rules, enforced in code:
 *  - an existing value is never overwritten, whoever entered it; technologies are only filled when the account has none;
 *  - the legal name is never changed;
 *  - a record below the confidence floor is ignored;
 *  - every accepted record is stored as a source record with provider, retrieval time and confidence.
 */
export const MIN_CONFIDENCE = 0.5;
const MAX_TECH = 30;

const record = z.object({
  ref: z.string().min(1).max(200), industry: z.string().trim().min(2).max(80).optional(), employeeBand: z.string().trim().regex(/^\d{1,6}(\s?[-–]\s?\d{1,6}|\+)$/).max(20).optional(),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(), technologies: z.array(z.string().trim().min(1).max(60)).max(60).optional(),
  legalName: z.string().max(200).optional(), confidence: z.number().min(0).max(1),
});

const breakers = new Map<string, CircuitBreaker>();
const breakerFor = (id: string): CircuitBreaker => { let b = breakers.get(id); if (!b) breakers.set(id, (b = new CircuitBreaker(`Firmographic provider ${id}`))); return b; };

export async function getFirmographicWaterfall(ctx: Ctx): Promise<ProviderStep[]> {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select().from(enrichmentWaterfall).where(and(eq(enrichmentWaterfall.organizationId, ctx.organizationId), eq(enrichmentWaterfall.capability, "firmographics")));
    return mergeWithConfig(getFirmographicProviders(), rows);
  });
}

export const firmographicWaterfallInput = z.object({ steps: z.array(z.object({ providerId: z.string().min(1).max(80), enabled: z.boolean() })).min(1).max(20) });

export async function setFirmographicWaterfall(ctx: Ctx, input: z.infer<typeof firmographicWaterfallInput>): Promise<ProviderStep[]> {
  authorize(ctx, "integration:manage");
  const known = new Set(getFirmographicProviders().map((p) => p.meta.id));
  const ids = input.steps.map((s) => s.providerId);
  if (new Set(ids).size !== ids.length) throw invalid("A provider can appear only once.");
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw invalid(`Unknown provider: ${unknown.join(", ")}`);
  await withTenant(ctx.organizationId, async (tx) => {
    await tx.delete(enrichmentWaterfall).where(and(eq(enrichmentWaterfall.organizationId, ctx.organizationId), eq(enrichmentWaterfall.capability, "firmographics")));
    await tx.insert(enrichmentWaterfall).values(input.steps.map((s, i) => ({ organizationId: ctx.organizationId, capability: "firmographics", providerId: s.providerId, position: i + 1, enabled: s.enabled, updatedBy: ctx.userId })));
    await audit(tx, ctx, { action: "enrichment.firmographic_waterfall_configured", objectType: "integration", details: { order: input.steps.map((s) => `${s.providerId}${s.enabled ? "" : " (off)"}`) } });
  });
  return getFirmographicWaterfall(ctx);
}

export type FirmographicSummary = {
  accountId: string; status: "complete" | "partial" | "no_domain" | "no_provider" | "budget_exhausted"; filled: string[]; stillMissing: string[]; spentUsd: number;
  providers: { providerId: string; status: AttemptStatus; filled: string[]; replayed: boolean }[];
};

const missingOf = (a: { industry: string | null; employeeBand: string | null; countryCode: string | null; technologies: string[] }): string[] =>
  [!a.industry && "industry", !a.employeeBand && "employeeBand", !a.countryCode && "countryCode", a.technologies.length === 0 && "technologies"].filter(Boolean) as string[];

export async function enrichAccountFirmographics(organizationId: string, accountId: string, options: { runKey: string; requestedBy?: string }): Promise<FirmographicSummary> {
  const { runKey, requestedBy } = options;
  const { account, plan } = await withTenant(organizationId, async (tx) => {
    const [a] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!a) throw notFound("Account");
    const rows = await tx.select().from(enrichmentWaterfall).where(and(eq(enrichmentWaterfall.organizationId, organizationId), eq(enrichmentWaterfall.capability, "firmographics")));
    const available = getFirmographicProviders();
    const byId = new Map(available.map((p) => [p.meta.id, p]));
    return { account: a, plan: mergeWithConfig(available, rows).filter((s) => s.enabled).map((s) => ({ step: s, provider: byId.get(s.providerId) as FirmographicProvider })) };
  });
  const summary: FirmographicSummary = { accountId, status: "partial", filled: [], stillMissing: missingOf(account), spentUsd: 0, providers: [] };
  if (!account.primaryDomain) return { ...summary, status: "no_domain" };
  if (!plan.length) return { ...summary, status: "no_provider" };
  if (!summary.stillMissing.length) return { ...summary, status: "complete" };
  let maxMicro: number;
  try { maxMicro = Math.round((await allowance(organizationId)) * MICRO); } catch (e) { if (e instanceof AppError && e.code === "BUDGET_EXCEEDED") return { ...summary, status: "budget_exhausted" }; throw e; }

  const attempt = (providerId: string, row: { status: AttemptStatus; returned?: number; accepted?: number; costMicro?: number; latencyMs?: number; errorCode?: string }) =>
    withTenant(organizationId, (tx) => tx.insert(enrichmentAttempts).values({
      organizationId, accountId, runKey, providerId, stage: "firmographics", status: row.status, recordsReturned: row.returned ?? 0, recordsAccepted: row.accepted ?? 0,
      costMicroUsd: row.costMicro ?? 0, latencyMs: row.latencyMs ?? 0, errorCode: row.errorCode, requestedBy,
    }).onConflictDoUpdate({
      target: [enrichmentAttempts.organizationId, enrichmentAttempts.accountId, enrichmentAttempts.runKey, enrichmentAttempts.providerId, enrichmentAttempts.stage],
      set: { status: row.status, recordsReturned: row.returned ?? 0, recordsAccepted: row.accepted ?? 0, costMicroUsd: row.costMicro ?? 0, latencyMs: row.latencyMs ?? 0, errorCode: row.errorCode ?? null, startedAt: new Date() },
    }).then(() => undefined));

  const prior = await withTenant(organizationId, (tx) => tx.select().from(enrichmentAttempts).where(and(eq(enrichmentAttempts.organizationId, organizationId), eq(enrichmentAttempts.accountId, accountId), eq(enrichmentAttempts.runKey, runKey), eq(enrichmentAttempts.stage, "firmographics"))));
  let spent = prior.reduce((n, p) => n + p.costMicroUsd, 0);

  for (const { step, provider } of plan) {
    if (!summary.stillMissing.length) break;
    const done = prior.find((p) => p.providerId === step.providerId && (p.status === "success" || p.status === "empty"));
    if (done) { summary.providers.push({ providerId: step.providerId, status: done.status as AttemptStatus, filled: [], replayed: true }); continue; }
    const cost = Math.round(step.costPerRecordUsd * MICRO);
    if (spent + cost > maxMicro) { await attempt(step.providerId, { status: "skipped_budget" }); summary.providers.push({ providerId: step.providerId, status: "skipped_budget", filled: [], replayed: false }); continue; }
    const breaker = breakerFor(step.providerId);
    if (breaker.state === "open") { await attempt(step.providerId, { status: "skipped_breaker" }); summary.providers.push({ providerId: step.providerId, status: "skipped_breaker", filled: [], replayed: false }); continue; }

    const started = Date.now();
    let raw;
    try {
      raw = await breaker.run(() => withRetry(() => provider.firmographics(account.primaryDomain!)));
    } catch (error) {
      const code = error instanceof AppError ? error.code : "PROVIDER_UNAVAILABLE";
      await attempt(step.providerId, { status: "error", latencyMs: Date.now() - started, errorCode: code });
      summary.providers.push({ providerId: step.providerId, status: "error", filled: [], replayed: false });
      continue;
    }
    spent += cost;
    const parsed = raw === null ? null : record.safeParse(raw);
    if (!parsed || !parsed.success || parsed.data.confidence < MIN_CONFIDENCE) {
      await attempt(step.providerId, { status: "empty", returned: raw === null ? 0 : 1, costMicro: cost, latencyMs: Date.now() - started });
      summary.providers.push({ providerId: step.providerId, status: "empty", filled: [], replayed: false });
      continue;
    }
    const rec = parsed.data;
    const filled = await withTenant(organizationId, async (tx) => {
      const [current] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, organizationId), eq(accounts.id, accountId))).for("update");
      if (!current) return [] as string[];
      const patch: Partial<typeof accounts.$inferInsert> = {};
      const did: string[] = [];
      if (rec.industry && !current.industry) { patch.industry = rec.industry; did.push("industry"); }
      if (rec.employeeBand && !current.employeeBand) { patch.employeeBand = rec.employeeBand; did.push("employeeBand"); }
      if (rec.countryCode && !current.countryCode) { patch.countryCode = rec.countryCode; did.push("countryCode"); }
      const have = new Set(current.technologies.map((t) => t.toLowerCase()));
      const added = (rec.technologies ?? []).filter((t) => !have.has(t.toLowerCase())).slice(0, Math.max(0, MAX_TECH - current.technologies.length));
      if (added.length && current.technologies.length === 0) { patch.technologies = [...new Set(added)]; did.push("technologies"); }
      if (!did.length) return did;
      await tx.update(accounts).set(patch).where(eq(accounts.id, accountId));
      await tx.insert(accountSources).values({
        organizationId, accountId, provider: step.providerId, externalRecordId: `${rec.ref}:firmographics`, usageNote: "firmographics|Provider firmographics. Filled empty fields only.",
        summary: `Filled ${did.join(", ")}: ${[patch.industry, patch.employeeBand, patch.countryCode, patch.technologies?.join(", ")].filter(Boolean).join("; ")}`.slice(0, 500), confidence: rec.confidence,
      }).onConflictDoNothing();
      await scoreAccount(tx, organizationId, accountId);
      await audit(tx, { organizationId, userId: requestedBy, actorType: requestedBy ? "user" : "system" }, { action: "account.firmographics_filled", objectType: "account", objectId: accountId, details: { provider: step.providerId, fields: did } });
      return did;
    });
    await attempt(step.providerId, { status: "success", returned: 1, accepted: filled.length, costMicro: cost, latencyMs: Date.now() - started });
    summary.providers.push({ providerId: step.providerId, status: "success", filled, replayed: false });
    summary.filled.push(...filled);
    summary.stillMissing = summary.stillMissing.filter((f) => !filled.includes(f));
  }
  summary.spentUsd = spent / MICRO;
  summary.status = summary.stillMissing.length ? "partial" : "complete";
  return summary;
}
