import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { accountFacts, accounts, accountSources, icpVersions, serviceOfferings } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AppError, notFound } from "@/lib/errors";
import { enforceEvidence, researchAgent, signalAgent } from "@/modules/agents/definitions";
import { runAgent } from "@/modules/agents/runtime";
import { upsertContact } from "@/modules/contacts/service";
import { getDiscoveryProviders, getEnrichmentProviders, getResearchProviders } from "@/modules/integrations/providers";
import { scoreAccount } from "@/modules/scoring/service";
import { ingestSignal, SIGNAL_TYPES } from "@/modules/signals/service";
import { upsertAccount } from "./service";

const DAY = 86_400_000;
const USAGE = "Fictional demo data. No external rights or real-world meaning.";

async function loadAccount(organizationId: string, accountId: string) {
  return withTenant(organizationId, async (tx) => {
    const [a] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!a) throw notFound("Account");
    return a;
  });
}

/** Fictional demo data never leaves the process, and real sources are never asked about fictional companies. */
const isFictional = (domain: string): boolean => domain.endsWith(".example");
const appliesTo = (providerId: string, domain: string): boolean => (providerId === "demo_directory") === isFictional(domain);

/** Finds companies matching an ICP version through every configured discovery provider and stages them with provenance. */
export async function discoverAccounts(organizationId: string, icpVersionId: string, limit = 25) {
  const filter = await withTenant(organizationId, async (tx) => {
    const [v] = await tx.select().from(icpVersions).where(and(eq(icpVersions.organizationId, organizationId), eq(icpVersions.id, icpVersionId)));
    if (!v) throw notFound("ICP version");
    return { markets: v.markets, industries: v.industries, employeeBands: v.employeeBands };
  });
  const providers = getDiscoveryProviders();
  if (!providers.length) throw new AppError("PROVIDER_UNAVAILABLE", "No discovery source is configured. Set PUBLIC_DATA_SOURCES, connect a licensed provider, or import a CSV.");
  const result = { found: 0, inserted: 0, duplicates: 0, review: 0, accountIds: [] as string[] };
  for (const provider of providers) {
    // Providers retry internally with their own limits; wrapping again would multiply waits (3 x 3 attempts).
    const found = await provider.search(filter, Math.min(limit, 50));
    result.found += found.length;
    for (const c of found) {
      await withTenant(organizationId, async (tx) => {
        const r = await upsertAccount(tx, { organizationId }, { ...c, industry: c.industry || undefined, employeeBand: c.employeeBand || undefined, countryCode: c.countryCode || undefined }, {
          provider: provider.meta.id, externalRecordId: c.ref, sourceUrl: `https://${c.domain}`, usageNote: provider.meta.simulated ? USAGE : `Discovered via ${provider.meta.displayName}`, confidence: provider.meta.defaultConfidence ?? (provider.meta.simulated ? 0.8 : 0.65),
        });
        if (r.outcome === "inserted") result.inserted++;
        else if (r.outcome === "duplicate") result.duplicates++;
        else result.review++;
        if (r.outcome !== "review") {
          result.accountIds.push(r.accountId);
          await scoreAccount(tx, organizationId, r.accountId);
        }
      });
    }
  }
  return result;
}

export async function collectEvidence(organizationId: string, accountId: string): Promise<{ evidence: number; sources: string[]; errors: string[] }> {
  const account = await loadAccount(organizationId, accountId);
  const out = { evidence: 0, sources: [] as string[], errors: [] as string[] };
  if (!account.primaryDomain) return out;
  const domain = account.primaryDomain;
  for (const provider of getResearchProviders().filter((p) => appliesTo(p.meta.id, domain))) {
    try {
      const items = await provider.evidence(domain, { name: account.legalName });
      await withTenant(organizationId, async (tx) => {
        for (const e of items) {
          await tx.insert(accountSources).values({
            organizationId, accountId, provider: provider.meta.id, externalRecordId: `${e.ref}:${e.kind}`, sourceUrl: e.sourceUrl, usageNote: `${e.kind}|${e.sourceName}. ${e.usageNote ?? USAGE}`,
            publishedAt: new Date(Date.now() - e.publishedDaysAgo * DAY), summary: e.summary, confidence: e.confidence,
          }).onConflictDoNothing();
        }
      });
      out.evidence += items.length;
      out.sources.push(provider.meta.id);
    } catch (error) {
      // One unavailable source must not stop the others; the run records what could not be reached.
      out.errors.push(`${provider.meta.id}: ${error instanceof Error ? error.message : "failed"}`.slice(0, 200));
    }
  }
  if (!out.sources.length && out.errors.length) throw new AppError("PROVIDER_UNAVAILABLE", `No evidence source could be reached (${out.errors.join("; ")}).`);
  return out;
}

async function evidenceFor(organizationId: string, accountId: string) {
  const rows = await withTenant(organizationId, (tx) =>
    tx.select().from(accountSources).where(and(eq(accountSources.organizationId, organizationId), eq(accountSources.accountId, accountId))).orderBy(asc(accountSources.createdAt), asc(accountSources.id)).limit(30));
  return rows.filter((r) => r.summary).map((r) => {
    const [kind, rest] = r.usageNote?.includes("|") ? r.usageNote.split("|") : ["profile", r.usageNote ?? r.provider];
    return { id: r.id, kind: kind!, sourceName: rest!.split(". ")[0]!, sourceUrl: r.sourceUrl, summary: r.summary!, publishedAt: (r.publishedAt ?? r.retrievedAt).toISOString(), confidence: r.confidence ?? 0.5 };
  });
}

export async function synthesizeAccount(organizationId: string, accountId: string, runId: string): Promise<{ facts: number; unknowns: string[] }> {
  const account = await loadAccount(organizationId, accountId);
  const evidence = await evidenceFor(organizationId, accountId);
  const raw = await runAgent(organizationId, runId, "synthesize", researchAgent, { company: account.legalName, industry: account.industry, countryCode: account.countryCode, evidence });
  const output = enforceEvidence(raw, evidence);
  await withTenant(organizationId, async (tx) => {
    for (const f of output.facts) {
      await tx.insert(accountFacts).values({ organizationId, accountId, factKey: f.key, value: f.value, status: f.status, confidence: f.confidence, evidenceIds: f.evidenceIds, agentRunId: runId }).onConflictDoNothing();
    }
    await tx.update(accounts).set({ lastResearchedAt: new Date() }).where(eq(accounts.id, accountId));
  });
  return { facts: output.facts.length, unknowns: output.unknowns };
}

/** Imports business contacts from licensed providers. Public sources do not know people, so without one this adds nothing. */
export async function enrichContacts(organizationId: string, accountId: string): Promise<{ contacts: number; providers: number }> {
  const account = await loadAccount(organizationId, accountId);
  if (!account.primaryDomain) return { contacts: 0, providers: 0 };
  const domain = account.primaryDomain;
  const providers = getEnrichmentProviders().filter((p) => appliesTo(p.meta.id, domain));
  let count = 0;
  for (const provider of providers) {
    const people = await provider.contacts(domain);
    await withTenant(organizationId, async (tx) => {
      for (const p of people) {
        await upsertContact(tx, organizationId, accountId,
          { fullName: p.fullName, businessEmail: p.businessEmail ?? undefined, jobTitle: p.jobTitle, seniority: p.seniority, countryCode: p.countryCode, verification: p.verification, confidence: p.confidence },
          { provider: provider.meta.id, externalRecordId: p.ref, usageNote: provider.meta.simulated ? USAGE : `Provided by ${provider.meta.displayName}` });
      }
    });
    count += people.length;
  }
  return { contacts: count, providers: providers.length };
}

export async function detectSignals(organizationId: string, accountId: string, runId: string): Promise<{ created: number }> {
  const account = await loadAccount(organizationId, accountId);
  const events = (await evidenceFor(organizationId, accountId)).filter((e) => (SIGNAL_TYPES as readonly string[]).includes(e.kind));
  if (!events.length) return { created: 0 };
  const services = await withTenant(organizationId, (tx) =>
    tx.select({ id: serviceOfferings.id, code: serviceOfferings.code, name: serviceOfferings.name }).from(serviceOfferings).where(and(eq(serviceOfferings.organizationId, organizationId), inArray(serviceOfferings.status, ["active", "draft"]))));
  const output = await runAgent(organizationId, runId, "signals", signalAgent, { company: account.legalName, events, services: services.map(({ code, name }) => ({ code, name })) });
  let created = 0;
  await withTenant(organizationId, async (tx) => {
    for (const s of output.signals) {
      const source = events.find((e) => e.id === s.evidenceId);
      if (!source) continue; // unsupported by evidence: discard
      const result = await ingestSignal(tx, organizationId, {
        accountId, signalType: s.signalType, title: s.title, neutralSummary: s.neutralSummary, opportunityHypothesis: s.opportunityHypothesis,
        eventDate: new Date(source.publishedAt), confidence: Math.min(s.confidence, source.confidence), strength: s.strength,
        relevantServiceIds: services.filter((x) => s.serviceCodes.includes(x.code)).map((x) => x.id),
        evidence: [{ sourceType: "provider", sourceName: source.sourceName, sourceUrl: source.sourceUrl ?? undefined, publishedAt: new Date(source.publishedAt), shortSummary: source.summary, confidence: source.confidence }],
      });
      if (result.created) created++;
    }
  });
  return { created };
}

export async function rescore(organizationId: string, accountId: string): Promise<{ score: number | null }> {
  const results = await withTenant(organizationId, (tx) => scoreAccount(tx, organizationId, accountId));
  return { score: results.length ? Math.max(...results.map((r) => r.total)) : null };
}
