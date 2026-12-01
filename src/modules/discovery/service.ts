import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  accounts, discoveryRuns, discoverySearches, icpProfiles, icpVersions,
  type DiscoveredAccountItem, type DiscoveryCriteria,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { conflict, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { normalizeDomain, normalizeName } from "@/modules/accounts/normalize";
import { upsertAccount } from "@/modules/accounts/service";
import { discoveryFilterAgent } from "@/modules/agents/definitions";
import { runAgentTracked } from "@/modules/agents/runtime";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { getDiscoveryProviders } from "@/modules/integrations/providers";
import { scoreAccount } from "@/modules/scoring/service";
import { SIGNAL_TYPES } from "@/modules/signals/service";

const KNOWN_INDUSTRIES = ["Logistics", "Insurance", "Manufacturing", "Pharmaceuticals", "Retail", "Financial Services", "Healthcare", "Hospitality", "Technology", "Professional Services", "Energy"];
const KNOWN_TECHNOLOGIES = ["Power BI", "SQL Server", "Azure", "Oracle", "SAP", "Tableau", "AWS", "Snowflake", "Dynamics 365", "Databricks", "Salesforce", "Kubernetes"];

export const discoveryCriteriaSchema = z.object({
  markets: z.array(z.string().trim().toUpperCase().length(2)).max(20).default([]),
  industries: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  employeeBands: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
  technologies: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  signalCategories: z.array(z.enum(SIGNAL_TYPES)).max(9).default([]),
  keywords: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  excludeDomains: z.array(z.string().trim().max(200)).max(50).default([]),
  excludeExisting: z.boolean().default(true),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const discoveryRunInput = z.object({
  searchId: z.uuid().optional(),
  icpProfileId: z.uuid().optional(),
  criteria: discoveryCriteriaSchema,
  autoImport: z.boolean().default(false),
});

export const saveSearchInput = z.object({
  name: z.string().trim().min(2).max(120),
  naturalLanguagePrompt: z.string().trim().max(800).optional(),
  icpProfileId: z.uuid().optional(),
  criteria: discoveryCriteriaSchema,
  scheduleCron: z.string().trim().max(60).optional(),
});

export async function translateNaturalLanguageDiscovery(ctx: Ctx, prompt: string) {
  // Model calls cost money, so they need the same permission as other agent work, not just read access.
  authorize(ctx, "agent:run");
  const cleanPrompt = z.string().trim().min(3).max(800).parse(prompt);
  const output = await runAgentTracked(ctx, "translateDiscoveryQuery", discoveryFilterAgent, {
    prompt: cleanPrompt, knownMarkets: ["IN", "AE", "SA", "GB", "US"], knownIndustries: KNOWN_INDUSTRIES, knownTechnologies: KNOWN_TECHNOLOGIES,
  });
  return discoveryCriteriaSchema.parse({
    markets: output.markets, industries: output.industries, employeeBands: output.employeeBands, technologies: output.technologies,
    signalCategories: output.signalCategories, keywords: output.keywords, excludeDomains: [], excludeExisting: true, limit: 20,
  });
}

export function previewDiscoveryExecution(criteria: DiscoveryCriteria) {
  const providers = getDiscoveryProviders();
  return {
    providers: providers.map((p) => ({
      id: p.meta.id,
      displayName: p.meta.displayName,
      simulated: p.meta.simulated,
      costPerRecordUsd: p.meta.costPerRecordUsd,
      rateLimitPerMin: p.meta.rateLimitPerMin,
    })),
    maxRecords: criteria.limit * providers.length,
    estimatedMaxCostUsd: Number((providers.reduce((sum, p) => sum + p.meta.costPerRecordUsd * criteria.limit, 0)).toFixed(4)),
    ready: providers.length > 0,
  };
}

type RunRow = typeof discoveryRuns.$inferSelect;

/** Validates, records a queued run and returns immediately. The provider calls happen in performDiscoveryRun. */
export async function createDiscoveryRun(ctx: Ctx, input: z.infer<typeof discoveryRunInput>): Promise<RunRow> {
  authorize(ctx, "agent:run");
  const providers = getDiscoveryProviders();
  if (!providers.length) {
    throw invalid("No discovery providers are configured in this environment. Enable DEMO_MODE or configure DATA_PROVIDER_URL.");
  }
  const preview = previewDiscoveryExecution(input.criteria);
  return withTenant(ctx.organizationId, async (tx) => {
    let icpVersionId: string | null = null;
    if (input.icpProfileId) {
      const [p] = await tx.select({ id: icpProfiles.id, currentVersion: icpProfiles.currentVersion }).from(icpProfiles)
        .where(and(eq(icpProfiles.organizationId, ctx.organizationId), eq(icpProfiles.id, input.icpProfileId)));
      if (!p) throw notFound("ICP profile");
      const [v] = await tx.select({ id: icpVersions.id }).from(icpVersions).where(and(eq(icpVersions.icpProfileId, p.id), eq(icpVersions.version, p.currentVersion)));
      icpVersionId = v?.id ?? null;
    }
    if (input.searchId) {
      const [saved] = await tx.select({ id: discoverySearches.id }).from(discoverySearches).where(and(eq(discoverySearches.organizationId, ctx.organizationId), eq(discoverySearches.id, input.searchId)));
      if (!saved) throw notFound("Saved search");
    }
    const [inserted] = await tx.insert(discoveryRuns).values({
      organizationId: ctx.organizationId, searchId: input.searchId ?? null, icpVersionId, criteria: input.criteria, status: "queued",
      providersUsed: providers.map((p) => p.meta.id), estimatedCostUsd: preview.estimatedMaxCostUsd, createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, { action: "discovery.run_queued", objectType: "discovery_run", objectId: inserted!.id, details: { providers: providers.length, limit: input.criteria.limit } });
    return inserted!;
  });
}

/**
 * Executes a queued run (called from a durable workflow step). Safe to call again: a finished or cancelled run is left
 * alone, and results are only written while the run is still "running", so a cancellation always wins.
 */
export async function performDiscoveryRun(organizationId: string, runId: string, autoImport: boolean, actorUserId: string | null): Promise<void> {
  const run = await withTenant(organizationId, async (tx) => {
    const [row] = await tx.update(discoveryRuns).set({ status: "running", startedAt: new Date() })
      .where(and(eq(discoveryRuns.organizationId, organizationId), eq(discoveryRuns.id, runId), inArray(discoveryRuns.status, ["queued", "running"]))).returning();
    return row;
  });
  if (!run) return;
  const isCancelled = () => withTenant(organizationId, async (tx) => {
    const [r] = await tx.select({ status: discoveryRuns.status }).from(discoveryRuns).where(eq(discoveryRuns.id, runId));
    return r?.status !== "running";
  });

  const providers = getDiscoveryProviders().filter((p) => run.providersUsed.includes(p.meta.id));
  const existingAccounts = await withTenant(organizationId, (tx) =>
    tx.select({ id: accounts.id, domain: accounts.primaryDomain, normalizedName: accounts.normalizedName })
      .from(accounts).where(and(eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt))));
  const domainMap = new Map(existingAccounts.filter((a) => a.domain).map((a) => [a.domain!, a]));
  const nameMap = new Map(existingAccounts.map((a) => [a.normalizedName, a]));

  const providerErrors: { provider: string; error: string }[] = [];
  const rawItems: DiscoveredAccountItem[] = [];
  const seenKeys = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const provider of providers) {
    if (await isCancelled()) return;
    try {
      const companies = await provider.search(run.criteria, run.criteria.limit);
      for (const c of companies) {
        const domain = normalizeDomain(c.domain) ?? c.domain.toLowerCase();
        const normName = normalizeName(c.legalName);
        const dedupeKey = domain || normName;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        const byDomain = domainMap.get(domain);
        const byName = nameMap.get(normName);
        if (run.criteria.excludeExisting && (byDomain || byName)) continue;
        const duplicateStatus: DiscoveredAccountItem["duplicateStatus"] = byDomain ? "existing_domain" : byName ? "possible_name_match" : "new";
        const missingFields = [
          c.countryCode ? null : "countryCode", c.industry ? null : "industry", c.employeeBand ? null : "employeeBand", c.technologies.length ? null : "technologies", "revenueBand",
        ].filter((x): x is string => Boolean(x));
        rawItems.push({
          ref: c.ref, legalName: c.legalName, domain, countryCode: c.countryCode, industry: c.industry, employeeBand: c.employeeBand, technologies: c.technologies,
          provider: provider.meta.id, sourceUrl: `https://${domain}`, retrievedAt: nowIso, confidence: provider.meta.defaultConfidence ?? (provider.meta.simulated ? 0.8 : 0.85), missingFields, duplicateStatus,
          existingAccountId: byDomain?.id ?? byName?.id,
        });
      }
    } catch (error) {
      // One failing provider must not discard the others' results.
      const message = error instanceof Error ? error.message : "Provider request failed";
      providerErrors.push({ provider: provider.meta.id, error: message.slice(0, 300) });
      log.warn("discovery provider failed without aborting run", { provider: provider.meta.id, error: message });
    }
  }
  if (await isCancelled()) return;

  let insertedCount = 0;
  let duplicateCount = 0;
  let reviewCount = 0;
  const finalStatus = providerErrors.length && rawItems.length ? "partial" : providerErrors.length && !rawItems.length ? "failed" : "completed";
  await withTenant(organizationId, async (tx) => {
    // Lock the run row: a concurrent cancellation either commits first (we write nothing) or waits for us.
    const [locked] = await tx.select({ status: discoveryRuns.status }).from(discoveryRuns).where(eq(discoveryRuns.id, runId)).for("update");
    if (locked?.status !== "running") return;
    if (autoImport) {
      for (const item of rawItems) {
        const outcome = await upsertAccount(tx, { organizationId, userId: actorUserId ?? undefined }, {
          legalName: item.legalName, domain: item.domain, countryCode: item.countryCode || undefined, industry: item.industry || undefined, employeeBand: item.employeeBand || undefined, technologies: item.technologies,
        }, {
          provider: item.provider, externalRecordId: item.ref, sourceUrl: item.sourceUrl,
          usageNote: item.provider === "demo_directory" ? "Fictional demo discovery data (.example)." : item.provider === "wikidata" ? "Wikidata (CC0). Community-maintained: verify before relying on it." : `Discovered via ${item.provider}`, confidence: item.confidence,
        });
        if (outcome.outcome === "inserted") {
          insertedCount++;
          item.importedAccountId = outcome.accountId;
          await scoreAccount(tx, organizationId, outcome.accountId);
        } else if (outcome.outcome === "duplicate") duplicateCount++;
        else reviewCount++;
      }
    }
    await tx.update(discoveryRuns).set({ status: finalStatus, providerErrors, totalFound: rawItems.length, insertedCount, duplicateCount, reviewCount, results: rawItems, finishedAt: new Date() }).where(eq(discoveryRuns.id, runId));
    if (run.searchId) await tx.update(discoverySearches).set({ lastRunAt: new Date() }).where(eq(discoverySearches.id, run.searchId));
    await audit(tx, { organizationId, userId: actorUserId, actorType: actorUserId ? "user" : "system" }, { action: "discovery.run_executed", objectType: "discovery_run", objectId: runId, details: { status: finalStatus, found: rawItems.length, errors: providerErrors.length } });
  });
}

/** Synchronous convenience (tests, scripts). The API enqueues a durable workflow instead of calling this. */
export async function executeDiscovery(ctx: Ctx, input: z.infer<typeof discoveryRunInput>) {
  const run = await createDiscoveryRun(ctx, input);
  await performDiscoveryRun(ctx.organizationId, run.id, input.autoImport, ctx.userId);
  return getDiscoveryRun(ctx, run.id);
}

export async function importDiscoveryRunSelection(ctx: Ctx, runId: string, refs: string[]): Promise<{ inserted: number; duplicates: number; review: number }> {
  authorize(ctx, "account:write");
  // An empty selection must never mean "everything": bulk imports are always explicit.
  if (!refs.length) throw invalid("Select at least one discovered account to import.");
  return withTenant(ctx.organizationId, async (tx) => {
    const [run] = await tx.select().from(discoveryRuns).where(and(eq(discoveryRuns.organizationId, ctx.organizationId), eq(discoveryRuns.id, runId))).for("update");
    if (!run) throw notFound("Discovery run");
    if (!["completed", "partial"].includes(run.status)) throw conflict("Only finished discovery runs can be imported.");
    const selected = new Set(refs);
    const results = [...run.results];
    let inserted = 0;
    let duplicates = 0;
    let review = 0;
    for (const item of results) {
      if (!selected.has(item.ref)) continue;
      if (item.importedAccountId) {
        duplicates++;
        continue;
      }
      const outcome = await upsertAccount(tx, ctx, {
        legalName: item.legalName, domain: item.domain, countryCode: item.countryCode || undefined,
        industry: item.industry || undefined, employeeBand: item.employeeBand || undefined, technologies: item.technologies,
      }, {
        provider: item.provider,
        externalRecordId: item.ref,
        sourceUrl: item.sourceUrl,
        usageNote: item.provider === "demo_directory" ? "Fictional demo discovery data (.example)." : item.provider === "wikidata" ? "Wikidata (CC0). Community-maintained: verify before relying on it." : `Discovered via ${item.provider}`,
        confidence: item.confidence,
      });
      if (outcome.outcome === "inserted") {
        inserted++;
        item.importedAccountId = outcome.accountId;
        await scoreAccount(tx, ctx.organizationId, outcome.accountId);
      } else if (outcome.outcome === "duplicate") duplicates++;
      else review++;
    }
    await tx.update(discoveryRuns).set({
      results,
      insertedCount: run.insertedCount + inserted,
      duplicateCount: run.duplicateCount + duplicates,
      reviewCount: run.reviewCount + review,
    }).where(eq(discoveryRuns.id, run.id));
    await audit(tx, ctx, { action: "discovery.imported", objectType: "discovery_run", objectId: runId, details: { inserted, duplicates, review } });
    return { inserted, duplicates, review };
  });
}

export async function saveDiscoverySearch(ctx: Ctx, input: z.infer<typeof saveSearchInput>) {
  authorize(ctx, "account:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(discoverySearches).values({
      organizationId: ctx.organizationId,
      name: input.name,
      naturalLanguagePrompt: input.naturalLanguagePrompt,
      icpProfileId: input.icpProfileId ?? null,
      criteria: input.criteria,
      scheduleCron: input.scheduleCron ?? null,
      createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, { action: "discovery.search_saved", objectType: "discovery_search", objectId: row!.id });
    return row!;
  });
}

export async function listDiscoverySearches(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select().from(discoverySearches).where(eq(discoverySearches.organizationId, ctx.organizationId)).orderBy(desc(discoverySearches.createdAt)).limit(50));
}

export async function listDiscoveryRuns(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select().from(discoveryRuns).where(eq(discoveryRuns.organizationId, ctx.organizationId)).orderBy(desc(discoveryRuns.createdAt)).limit(30));
}

export async function getDiscoveryRun(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const [run] = await tx.select().from(discoveryRuns).where(and(eq(discoveryRuns.organizationId, ctx.organizationId), eq(discoveryRuns.id, id)));
    if (!run) throw notFound("Discovery run");
    return run;
  });
}

export async function cancelDiscoveryRun(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "agent:run");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(discoveryRuns).set({ status: "cancelled", finishedAt: new Date() })
      .where(and(eq(discoveryRuns.organizationId, ctx.organizationId), eq(discoveryRuns.id, id), inArray(discoveryRuns.status, ["queued", "running"])))
      .returning({ id: discoveryRuns.id });
    if (!rows.length) throw conflict("Only queued or running discovery jobs can be cancelled.");
    await audit(tx, ctx, { action: "discovery.run_cancelled", objectType: "discovery_run", objectId: id });
  });
}
