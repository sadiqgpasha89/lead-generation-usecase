import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { accountContacts, accounts, contacts, contactSources, enrichmentAttempts, enrichmentWaterfall, verificationEnum } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { AppError, invalid, notFound } from "@/lib/errors";
import { CircuitBreaker, withRetry } from "@/lib/resilience";
import { upsertContact } from "@/modules/contacts/service";
import { audit } from "@/modules/audit/service";
import { isPersonalEmail } from "@/modules/governance/eligibility";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { normalizeEmail } from "@/modules/governance/suppression";
import { getContactProviders, getVerificationProvider, type ContactEnrichmentProvider, type ProviderMetadata } from "@/modules/integrations/providers";
import { dispatchEvent, drainRuns } from "@/modules/workflows/service";
import { allowance } from "./budget";
import { scoreAccount } from "@/modules/scoring/service";

/**
 * Contact enrichment waterfall: providers are tried in the organisation's configured order and the run stops as soon as
 * the account has enough usable contacts or the budget is spent. Deterministic code owns ordering, budget, validation
 * and merging; providers only supply records, and every accepted record keeps its provider and retrieval time.
 */
export const TARGET_USABLE_CONTACTS = 3;
export const DEFAULT_MAX_COST_USD = 1;
const VERIFY_BATCH = 25;
const MICRO = 1_000_000;

export type Verification = (typeof verificationEnum.enumValues)[number];
/** Higher is stronger. Statuses outside this table (invalid, disputed, stale) are never overwritten by provider data. */
const RANK: Partial<Record<Verification, number>> = { unknown: 0, unverified: 1, provider_reported: 2, verified: 3 };
const OVERWRITABLE: Verification[] = ["unknown", "unverified", "provider_reported"];
const USABLE: Verification[] = ["verified", "provider_reported"];

const providerContact = z.object({
  ref: z.string().min(1).max(200), fullName: z.string().trim().min(2).max(120), businessEmail: z.email().max(200).nullable(),
  jobTitle: z.string().trim().max(120).nullish(), seniority: z.string().trim().max(60).nullish(),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullish(),
  verification: z.enum(["verified", "provider_reported", "unverified"]), confidence: z.number().min(0).max(1),
});

const breakers = new Map<string, CircuitBreaker>();
const breakerFor = (id: string): CircuitBreaker => {
  let b = breakers.get(id);
  if (!b) breakers.set(id, (b = new CircuitBreaker(`Enrichment provider ${id}`)));
  return b;
};

export type ProviderStep = { providerId: string; displayName: string; simulated: boolean; costPerRecordUsd: number; enabled: boolean; position: number };

export function mergeWithConfig(available: { meta: ProviderMetadata }[], rows: { providerId: string; position: number; enabled: boolean }[]): ProviderStep[] {
  const byId = new Map(rows.map((r) => [r.providerId, r]));
  const listed = available.filter((p) => byId.has(p.meta.id)).sort((a, b) => byId.get(a.meta.id)!.position - byId.get(b.meta.id)!.position);
  const unlisted = available.filter((p) => !byId.has(p.meta.id));
  return [...listed, ...unlisted].map((p, i) => ({
    providerId: p.meta.id, displayName: p.meta.displayName, simulated: p.meta.simulated, costPerRecordUsd: p.meta.costPerRecordUsd,
    enabled: byId.get(p.meta.id)?.enabled ?? true, position: i + 1,
  }));
}

async function configuredSteps(tx: Tx, organizationId: string): Promise<{ steps: ProviderStep[]; providers: Map<string, ContactEnrichmentProvider> }> {
  const available = getContactProviders();
  const rows = await tx.select().from(enrichmentWaterfall).where(and(eq(enrichmentWaterfall.organizationId, organizationId), eq(enrichmentWaterfall.capability, "contacts")));
  return { steps: mergeWithConfig(available, rows), providers: new Map(available.map((p) => [p.meta.id, p])) };
}

export async function getWaterfall(ctx: Ctx): Promise<ProviderStep[]> {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => (await configuredSteps(tx, ctx.organizationId)).steps);
}

export const waterfallInput = z.object({
  steps: z.array(z.object({ providerId: z.string().min(1).max(80), enabled: z.boolean() })).min(1).max(20),
});

export async function setWaterfall(ctx: Ctx, input: z.infer<typeof waterfallInput>): Promise<ProviderStep[]> {
  authorize(ctx, "integration:manage");
  const known = new Set(getContactProviders().map((p) => p.meta.id));
  const ids = input.steps.map((s) => s.providerId);
  if (new Set(ids).size !== ids.length) throw invalid("A provider can appear only once.");
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw invalid(`Unknown provider: ${unknown.join(", ")}`);
  return withTenant(ctx.organizationId, async (tx) => {
    await tx.delete(enrichmentWaterfall).where(and(eq(enrichmentWaterfall.organizationId, ctx.organizationId), eq(enrichmentWaterfall.capability, "contacts")));
    await tx.insert(enrichmentWaterfall).values(input.steps.map((s, i) => ({ organizationId: ctx.organizationId, providerId: s.providerId, position: i + 1, enabled: s.enabled, updatedBy: ctx.userId })));
    await audit(tx, ctx, { action: "enrichment.waterfall_configured", objectType: "integration", details: { order: input.steps.map((s) => `${s.providerId}${s.enabled ? "" : " (off)"}`) } });
    return (await configuredSteps(tx, ctx.organizationId)).steps;
  });
}

export type AttemptStatus = "success" | "empty" | "error" | "skipped_budget" | "skipped_breaker";
export type EnrichmentSummary = {
  accountId: string; status: "satisfied" | "exhausted" | "no_domain"; usableContacts: number; contactsAccepted: number; contactsRejected: number;
  providers: { providerId: string; status: AttemptStatus; returned: number; accepted: number; replayed: boolean }[];
  verification: { providerId: string | null; checked: number; verified: number; invalid: number };
  spentUsd: number;
};

async function usableCount(tx: Tx, organizationId: string, accountId: string): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(accountContacts)
    .innerJoin(contacts, eq(contacts.id, accountContacts.contactId))
    .where(and(eq(accountContacts.organizationId, organizationId), eq(accountContacts.accountId, accountId), isNull(contacts.deletedAt),
      sql`${contacts.businessEmail} is not null`, inArray(contacts.verificationStatus, USABLE)));
  return row?.n ?? 0;
}

type Incoming = z.infer<typeof providerContact>;

/** Creates the contact or conservatively merges into an existing one. Provider data never downgrades, never overwrites present fields. */
async function mergeContact(tx: Tx, organizationId: string, accountId: string, p: Incoming, source: { provider: string; usageNote: string }): Promise<"created" | "updated" | "unchanged" | "rejected"> {
  const email = p.businessEmail ? normalizeEmail(p.businessEmail) : null;
  if (email && isPersonalEmail(email)) return "rejected";
  const byEmail = email ? await tx.select().from(contacts).where(and(eq(contacts.organizationId, organizationId), eq(contacts.businessEmail, email), isNull(contacts.deletedAt))) : [];
  const byName = byEmail.length ? [] : await tx.select({ c: contacts }).from(accountContacts).innerJoin(contacts, eq(contacts.id, accountContacts.contactId))
    .where(and(eq(accountContacts.organizationId, organizationId), eq(accountContacts.accountId, accountId), isNull(contacts.deletedAt), sql`lower(${contacts.fullName}) = ${p.fullName.toLowerCase()}`)).then((r) => r.map((x) => x.c));
  const existing = byEmail[0] ?? byName[0];
  if (!existing) {
    await upsertContact(tx, organizationId, accountId, {
      fullName: p.fullName, businessEmail: email ?? undefined, jobTitle: p.jobTitle ?? undefined, seniority: p.seniority ?? undefined,
      countryCode: p.countryCode ?? undefined, verification: p.verification, confidence: p.confidence,
    }, { provider: source.provider, externalRecordId: p.ref, usageNote: source.usageNote });
    return "created";
  }
  const patch: Partial<typeof contacts.$inferInsert> = {};
  if (!existing.jobTitle && p.jobTitle) patch.jobTitle = p.jobTitle;
  if (!existing.seniority && p.seniority) patch.seniority = p.seniority;
  if (!existing.countryCode && p.countryCode) patch.countryCode = p.countryCode;
  if (!existing.businessEmail && email) {
    const [clash] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.organizationId, organizationId), eq(contacts.businessEmail, email), isNull(contacts.deletedAt)));
    if (!clash) patch.businessEmail = email;
  }
  const current = existing.verificationStatus;
  if (OVERWRITABLE.includes(current) && (RANK[p.verification] ?? 0) > (RANK[current] ?? 0)) {
    patch.verificationStatus = p.verification;
    patch.confidence = Math.max(existing.confidence, p.confidence);
    if (p.verification === "verified") patch.lastVerifiedAt = new Date();
  }
  await tx.insert(accountContacts).values({ organizationId, accountId, contactId: existing.id }).onConflictDoNothing();
  await tx.insert(contactSources).values({ organizationId, contactId: existing.id, provider: source.provider, externalRecordId: p.ref, usageNote: source.usageNote }).onConflictDoNothing();
  if (!Object.keys(patch).length) return "unchanged";
  await tx.update(contacts).set(patch).where(eq(contacts.id, existing.id));
  return "updated";
}

const codeOf = (error: unknown): string => (error instanceof AppError ? error.code : "UNKNOWN");

export type EnrichOptions = { runKey: string; maxCostUsd?: number; requestedBy?: string; targetContacts?: number };

/** Runs the waterfall for one account. Safe to replay with the same runKey: completed provider calls are not repeated. */
export async function enrichAccountContacts(organizationId: string, accountId: string, options: EnrichOptions): Promise<EnrichmentSummary> {
  const { runKey, requestedBy } = options;
  const target = options.targetContacts ?? TARGET_USABLE_CONTACTS;
  const { account, plan } = await withTenant(organizationId, async (tx) => {
    const [a] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!a) throw notFound("Account");
    const { steps, providers } = await configuredSteps(tx, organizationId);
    return { account: a, plan: steps.filter((s) => s.enabled).map((s) => ({ step: s, provider: providers.get(s.providerId)! })) };
  });
  const summary: EnrichmentSummary = {
    accountId, status: "exhausted", usableContacts: 0, contactsAccepted: 0, contactsRejected: 0, providers: [],
    verification: { providerId: null, checked: 0, verified: 0, invalid: 0 }, spentUsd: 0,
  };
  if (!account.primaryDomain) return { ...summary, status: "no_domain" };
  // The organization's per-run and daily limits always apply; a caller can only ask for less.
  const maxMicro = Math.round((await allowance(organizationId, options.maxCostUsd)) * MICRO);
  if (!plan.length) throw new AppError("PROVIDER_UNAVAILABLE", "No contact enrichment provider is enabled. Configure one under Settings → Enrichment.");

  let spent = 0;
  const record = (row: { providerId: string; stage: string; status: AttemptStatus; returned?: number; accepted?: number; costMicro?: number; latencyMs?: number; errorCode?: string }) =>
    withTenant(organizationId, (tx) => tx.insert(enrichmentAttempts).values({
      organizationId, accountId, runKey, providerId: row.providerId, stage: row.stage, status: row.status, recordsReturned: row.returned ?? 0,
      recordsAccepted: row.accepted ?? 0, costMicroUsd: row.costMicro ?? 0, latencyMs: row.latencyMs ?? 0, errorCode: row.errorCode, requestedBy,
    }).onConflictDoUpdate({
      target: [enrichmentAttempts.organizationId, enrichmentAttempts.accountId, enrichmentAttempts.runKey, enrichmentAttempts.providerId, enrichmentAttempts.stage],
      set: { status: row.status, recordsReturned: row.returned ?? 0, recordsAccepted: row.accepted ?? 0, costMicroUsd: row.costMicro ?? 0, latencyMs: row.latencyMs ?? 0, errorCode: row.errorCode ?? null, startedAt: new Date() },
    }).then(() => undefined));

  const prior = await withTenant(organizationId, (tx) => tx.select().from(enrichmentAttempts).where(and(eq(enrichmentAttempts.organizationId, organizationId), eq(enrichmentAttempts.accountId, accountId), eq(enrichmentAttempts.runKey, runKey))));
  for (const p of prior) spent += p.costMicroUsd;

  for (const { step, provider } of plan) {
    if ((await withTenant(organizationId, (tx) => usableCount(tx, organizationId, accountId))) >= target) break;
    const done = prior.find((p) => p.providerId === step.providerId && p.stage === "contacts" && (p.status === "success" || p.status === "empty"));
    if (done) {
      summary.providers.push({ providerId: step.providerId, status: done.status as AttemptStatus, returned: done.recordsReturned, accepted: done.recordsAccepted, replayed: true });
      continue;
    }
    const minCall = Math.round(step.costPerRecordUsd * MICRO);
    if (spent + minCall > maxMicro) {
      await record({ providerId: step.providerId, stage: "contacts", status: "skipped_budget" });
      summary.providers.push({ providerId: step.providerId, status: "skipped_budget", returned: 0, accepted: 0, replayed: false });
      continue;
    }
    const started = Date.now();
    let records: unknown[];
    try {
      records = await breakerFor(step.providerId).run(() => withRetry(() => provider.contacts(account.primaryDomain!))) as unknown[];
    } catch (error) {
      const open = error instanceof AppError && error.message.includes("temporarily unavailable");
      const status: AttemptStatus = open ? "skipped_breaker" : "error";
      await record({ providerId: step.providerId, stage: "contacts", status, latencyMs: Date.now() - started, errorCode: codeOf(error) });
      summary.providers.push({ providerId: step.providerId, status, returned: 0, accepted: 0, replayed: false });
      continue; // the waterfall moves on to the next provider
    }
    const valid: Incoming[] = [];
    for (const r of records.slice(0, 100)) {
      const parsed = providerContact.safeParse(r);
      if (parsed.success) valid.push(parsed.data);
      else summary.contactsRejected++;
    }
    const usageNote = step.simulated ? "Fictional demo data. No external rights or real-world meaning." : `Retrieved via ${step.displayName}.`;
    let accepted = 0;
    await withTenant(organizationId, async (tx) => {
      for (const p of valid) {
        const outcome = await mergeContact(tx, organizationId, accountId, p, { provider: step.providerId, usageNote });
        if (outcome === "rejected") summary.contactsRejected++;
        else if (outcome !== "unchanged") accepted++;
      }
    });
    const costMicro = Math.round(records.length * step.costPerRecordUsd * MICRO);
    spent += costMicro;
    summary.contactsAccepted += accepted;
    const status: AttemptStatus = records.length ? "success" : "empty";
    await record({ providerId: step.providerId, stage: "contacts", status, returned: records.length, accepted, costMicro, latencyMs: Date.now() - started });
    summary.providers.push({ providerId: step.providerId, status, returned: records.length, accepted, replayed: false });
  }

  await verifyAccountContacts(organizationId, accountId, record, summary, prior);
  summary.usableContacts = await withTenant(organizationId, async (tx) => {
    await scoreAccount(tx, organizationId, accountId);
    return usableCount(tx, organizationId, accountId);
  });
  summary.spentUsd = spent / MICRO;
  summary.status = summary.usableContacts >= target ? "satisfied" : "exhausted";
  // A coverage gap is only reported when every provider actually answered and there is still no usable contact.
  // Errors, open breakers and exhausted budgets are not a finding about the account. At most one event per account per day.
  if (summary.usableContacts === 0 && summary.providers.length > 0 && summary.providers.every((p) => p.status === "empty" || p.status === "success")) {
    await withTenant(organizationId, (tx) => dispatchEvent(tx, organizationId, { trigger: "contact_coverage_gap", accountId, refId: `${accountId}:${new Date().toISOString().slice(0, 10)}`, summary: "No usable contacts found by any enabled provider" }));
    await drainRuns(organizationId);
  }
  return summary;
}

async function verifyAccountContacts(
  organizationId: string, accountId: string,
  record: (row: { providerId: string; stage: string; status: AttemptStatus; returned?: number; accepted?: number; costMicro?: number; latencyMs?: number; errorCode?: string }) => Promise<void>,
  summary: EnrichmentSummary, prior: { providerId: string; stage: string; status: string }[],
): Promise<void> {
  let verifier: ReturnType<typeof getVerificationProvider>;
  try {
    verifier = getVerificationProvider();
  } catch {
    return; // no verification provider configured: contacts stay as the source reported them
  }
  if (prior.some((p) => p.providerId === verifier.meta.id && p.stage === "verification" && p.status !== "error")) return;
  const pending = await withTenant(organizationId, (tx) => tx.select({ id: contacts.id, email: contacts.businessEmail, status: contacts.verificationStatus, confidence: contacts.confidence }).from(accountContacts)
    .innerJoin(contacts, eq(contacts.id, accountContacts.contactId))
    .where(and(eq(accountContacts.organizationId, organizationId), eq(accountContacts.accountId, accountId), isNull(contacts.deletedAt), sql`${contacts.businessEmail} is not null`, inArray(contacts.verificationStatus, ["unknown", "unverified"])))
    .orderBy(asc(contacts.createdAt)).limit(VERIFY_BATCH));
  if (!pending.length) return;
  const started = Date.now();
  let verified = 0, invalidCount = 0;
  try {
    for (const c of pending) {
      const result = await withRetry(() => verifier.verify(c.email!));
      const next: Verification | null = result.status === "verified" ? "verified" : result.status === "invalid" ? "invalid" : null;
      if (!next) continue;
      await withTenant(organizationId, (tx) => tx.update(contacts).set({ verificationStatus: next, lastVerifiedAt: new Date(result.checkedAt), confidence: Math.max(c.confidence, result.confidence) }).where(eq(contacts.id, c.id)));
      if (next === "verified") verified++; else invalidCount++;
    }
  } catch (error) {
    await record({ providerId: verifier.meta.id, stage: "verification", status: "error", returned: pending.length, accepted: verified + invalidCount, latencyMs: Date.now() - started, errorCode: codeOf(error) });
    return;
  }
  summary.verification = { providerId: verifier.meta.id, checked: pending.length, verified, invalid: invalidCount };
  await record({ providerId: verifier.meta.id, stage: "verification", status: "success", returned: pending.length, accepted: verified + invalidCount, costMicro: Math.round(pending.length * verifier.meta.costPerRecordUsd * MICRO), latencyMs: Date.now() - started });
}

export const attemptsQuery = z.object({ accountId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

export async function listAttempts(ctx: Ctx, query: z.infer<typeof attemptsQuery>) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const where = [eq(enrichmentAttempts.organizationId, ctx.organizationId)];
    if (query.accountId) where.push(eq(enrichmentAttempts.accountId, query.accountId));
    return tx.select({
      id: enrichmentAttempts.id, accountId: enrichmentAttempts.accountId, accountName: accounts.legalName, providerId: enrichmentAttempts.providerId, stage: enrichmentAttempts.stage,
      status: enrichmentAttempts.status, returned: enrichmentAttempts.recordsReturned, accepted: enrichmentAttempts.recordsAccepted,
      costUsd: sql<number>`${enrichmentAttempts.costMicroUsd}::float / 1000000`, latencyMs: enrichmentAttempts.latencyMs, errorCode: enrichmentAttempts.errorCode, startedAt: enrichmentAttempts.startedAt,
    }).from(enrichmentAttempts).innerJoin(accounts, eq(accounts.id, enrichmentAttempts.accountId)).where(and(...where)).orderBy(desc(enrichmentAttempts.startedAt)).limit(query.limit);
  });
}
