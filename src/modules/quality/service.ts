import { and, asc, eq, gte, isNull, sql } from "drizzle-orm";
import { accountContacts, accounts, contacts, duplicateCandidates, enrichmentAttempts } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * Data quality is measured, never estimated: every figure below is a count over stored records.
 * The overall score is a fixed formula so it is reproducible and cannot be tuned by a model.
 */
export const STALE_RESEARCH_DAYS = 90;
export const STALE_VERIFICATION_DAYS = 180;
export const QUALITY_WEIGHTS = { accountCompleteness: 0.4, contactCompleteness: 0.3, coverage: 0.3 } as const;

export const pct = (part: number, whole: number): number => (whole === 0 ? 0 : Math.round((part / whole) * 100));

/** Pure: combines three 0–100 sub-scores. Returns null when there are no accounts to measure. */
export function overallScore(parts: { accountCompleteness: number; contactCompleteness: number; coverage: number }, accountCount: number): number | null {
  if (accountCount === 0) return null;
  return Math.round(parts.accountCompleteness * QUALITY_WEIGHTS.accountCompleteness + parts.contactCompleteness * QUALITY_WEIGHTS.contactCompleteness + parts.coverage * QUALITY_WEIGHTS.coverage);
}

const hasTech = sql`jsonb_array_length(${accounts.technologies}) > 0`;
const usableContact = sql`${contacts.businessEmail} is not null and ${contacts.verificationStatus} in ('verified','provider_reported')`;

/** Per-account completeness, 0–100: domain 20, industry 15, country 10, size 10, technologies 10, researched recently 15, a usable contact 20. */
const completenessExpr = (cutoff: Date) => sql<number>`(
  (case when ${accounts.primaryDomain} is not null then 20 else 0 end) +
  (case when ${accounts.industry} is not null then 15 else 0 end) +
  (case when ${accounts.countryCode} is not null then 10 else 0 end) +
  (case when ${accounts.employeeBand} is not null then 10 else 0 end) +
  (case when ${hasTech} then 10 else 0 end) +
  (case when ${accounts.lastResearchedAt} >= ${cutoff.toISOString()}::timestamptz then 15 else 0 end) +
  (case when exists (select 1 from account_contacts ac join contacts c on c.id = ac.contact_id where ac.account_id = target_accounts.id and c.deleted_at is null and c.business_email is not null and c.verification_status in ('verified','provider_reported')) then 20 else 0 end)
)::int`;

export async function getDataQuality(ctx: Ctx) {
  authorize(ctx, "data:read");
  const org = ctx.organizationId;
  const researchCutoff = new Date(Date.now() - STALE_RESEARCH_DAYS * 86_400_000);
  const verifyCutoff = new Date(Date.now() - STALE_VERIFICATION_DAYS * 86_400_000);
  const providerSince = new Date(Date.now() - 30 * 86_400_000);
  return withTenant(org, async (tx) => {
    const accountWhere = and(eq(accounts.organizationId, org), isNull(accounts.deletedAt));
    const [a] = await tx.select({
      total: sql<number>`count(*)::int`,
      domain: sql<number>`count(*) filter (where ${accounts.primaryDomain} is not null)::int`,
      industry: sql<number>`count(*) filter (where ${accounts.industry} is not null)::int`,
      country: sql<number>`count(*) filter (where ${accounts.countryCode} is not null)::int`,
      size: sql<number>`count(*) filter (where ${accounts.employeeBand} is not null)::int`,
      technologies: sql<number>`count(*) filter (where ${hasTech})::int`,
      fresh: sql<number>`count(*) filter (where ${accounts.lastResearchedAt} >= ${researchCutoff.toISOString()}::timestamptz)::int`,
      neverResearched: sql<number>`count(*) filter (where ${accounts.lastResearchedAt} is null)::int`,
    }).from(accounts).where(accountWhere);

    const contactWhere = and(eq(contacts.organizationId, org), isNull(contacts.deletedAt));
    const [c] = await tx.select({
      total: sql<number>`count(*)::int`,
      email: sql<number>`count(*) filter (where ${contacts.businessEmail} is not null)::int`,
      title: sql<number>`count(*) filter (where ${contacts.jobTitle} is not null)::int`,
      country: sql<number>`count(*) filter (where ${contacts.countryCode} is not null)::int`,
      verified: sql<number>`count(*) filter (where ${contacts.verificationStatus} = 'verified')::int`,
      usable: sql<number>`count(*) filter (where ${usableContact})::int`,
      invalid: sql<number>`count(*) filter (where ${contacts.verificationStatus} = 'invalid')::int`,
      staleVerification: sql<number>`count(*) filter (where ${contacts.verificationStatus} = 'verified' and (${contacts.lastVerifiedAt} is null or ${contacts.lastVerifiedAt} < ${verifyCutoff.toISOString()}::timestamptz))::int`,
    }).from(contacts).where(contactWhere);

    const [cov] = await tx.select({
      withUsable: sql<number>`count(distinct ${accountContacts.accountId})::int`,
    }).from(accountContacts).innerJoin(contacts, eq(contacts.id, accountContacts.contactId)).innerJoin(accounts, eq(accounts.id, accountContacts.accountId))
      .where(and(eq(accountContacts.organizationId, org), isNull(contacts.deletedAt), isNull(accounts.deletedAt), usableContact));

    const [dup] = await tx.select({ n: sql<number>`count(*)::int` }).from(duplicateCandidates).where(and(eq(duplicateCandidates.organizationId, org), eq(duplicateCandidates.status, "pending")));

    const providers = await tx.select({
      providerId: enrichmentAttempts.providerId, stage: enrichmentAttempts.stage,
      calls: sql<number>`count(*)::int`,
      succeeded: sql<number>`count(*) filter (where ${enrichmentAttempts.status} in ('success','empty'))::int`,
      empty: sql<number>`count(*) filter (where ${enrichmentAttempts.status} = 'empty')::int`,
      errors: sql<number>`count(*) filter (where ${enrichmentAttempts.status} = 'error')::int`,
      skipped: sql<number>`count(*) filter (where ${enrichmentAttempts.status} like 'skipped%')::int`,
      returned: sql<number>`coalesce(sum(${enrichmentAttempts.recordsReturned}), 0)::int`,
      accepted: sql<number>`coalesce(sum(${enrichmentAttempts.recordsAccepted}), 0)::int`,
      costUsd: sql<number>`coalesce(sum(${enrichmentAttempts.costMicroUsd}), 0)::float / 1000000`,
      avgLatencyMs: sql<number>`coalesce(avg(${enrichmentAttempts.latencyMs}) filter (where ${enrichmentAttempts.status} in ('success','empty')), 0)::int`,
    }).from(enrichmentAttempts).where(and(eq(enrichmentAttempts.organizationId, org), gte(enrichmentAttempts.startedAt, providerSince)))
      .groupBy(enrichmentAttempts.providerId, enrichmentAttempts.stage).orderBy(asc(enrichmentAttempts.providerId), asc(enrichmentAttempts.stage));

    const completeness = completenessExpr(researchCutoff);
    const weakest = await tx.select({
      id: accounts.id, name: accounts.legalName, domain: accounts.primaryDomain, completeness,
      lastResearchedAt: accounts.lastResearchedAt,
      contactCount: sql<number>`(select count(*)::int from account_contacts ac join contacts c on c.id = ac.contact_id where ac.account_id = target_accounts.id and c.deleted_at is null)`,
    }).from(accounts).where(and(accountWhere, sql`${accounts.status} not in ('customer','competitor','partner','excluded','archived')`))
      .orderBy(asc(completeness), asc(accounts.legalName), asc(accounts.id)).limit(15);

    const accountCompleteness = a!.total ? Math.round((pct(a!.domain, a!.total) + pct(a!.industry, a!.total) + pct(a!.country, a!.total) + pct(a!.size, a!.total) + pct(a!.technologies, a!.total) + pct(a!.fresh, a!.total)) / 6) : 0;
    const contactCompleteness = c!.total ? Math.round((pct(c!.email, c!.total) + pct(c!.title, c!.total) + pct(c!.country, c!.total) + pct(c!.usable, c!.total)) / 4) : 0;
    const coveragePct = pct(cov!.withUsable, a!.total);
    return {
      generatedAt: new Date().toISOString(),
      overall: overallScore({ accountCompleteness, contactCompleteness, coverage: coveragePct }, a!.total),
      weights: QUALITY_WEIGHTS,
      accounts: {
        total: a!.total, neverResearched: a!.neverResearched, completeness: accountCompleteness,
        fields: [
          { key: "domain", label: "Primary domain", present: a!.domain }, { key: "industry", label: "Industry", present: a!.industry },
          { key: "country", label: "Country", present: a!.country }, { key: "size", label: "Employee band", present: a!.size },
          { key: "technologies", label: "Technologies", present: a!.technologies }, { key: "fresh", label: `Researched in last ${STALE_RESEARCH_DAYS} days`, present: a!.fresh },
        ].map((f) => ({ ...f, percent: pct(f.present, a!.total) })),
      },
      contacts: {
        total: c!.total, completeness: contactCompleteness, invalid: c!.invalid, staleVerification: c!.staleVerification, verified: c!.verified, usable: c!.usable,
        fields: [
          { key: "email", label: "Business email", present: c!.email }, { key: "title", label: "Job title", present: c!.title },
          { key: "country", label: "Country", present: c!.country }, { key: "usable", label: "Verified or provider-reported", present: c!.usable },
        ].map((f) => ({ ...f, percent: pct(f.present, c!.total) })),
      },
      coverage: { accountsWithUsableContact: cov!.withUsable, accountsWithout: Math.max(0, a!.total - cov!.withUsable), percent: coveragePct },
      duplicatesPending: dup!.n,
      providers: providers.map((p) => ({ ...p, successRate: pct(p.succeeded, p.calls), yieldRate: pct(p.accepted, p.returned) })),
      weakestAccounts: weakest,
      thresholds: { staleResearchDays: STALE_RESEARCH_DAYS, staleVerificationDays: STALE_VERIFICATION_DAYS },
    };
  });
}
