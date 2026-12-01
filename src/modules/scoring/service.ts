import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accountContacts, accounts, contacts, icpProfiles, icpVersions, meetings, replies, scoreOverrides, scoreSnapshots, signalEvidence, signals, users,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { computeScore, computeScoreV2, type ScoreResult } from "./engine";

/**
 * Scores one account against the current version of every active ICP and keeps the best result as "latest".
 * Replays are no-ops while inputs are unchanged.
 */
export async function scoreAccount(tx: Tx, organizationId: string, accountId: string, now = new Date()): Promise<ScoreResult[]> {
  const org = organizationId;
  // Row lock serialises concurrent recalculation of the same account.
  const [account] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId), isNull(accounts.deletedAt))).for("update");
  if (!account) return [];
  const profiles = await tx.select({ version: icpVersions, serviceId: icpProfiles.serviceOfferingId })
    .from(icpProfiles)
    .innerJoin(icpVersions, and(eq(icpVersions.icpProfileId, icpProfiles.id), eq(icpVersions.version, icpProfiles.currentVersion)))
    .where(and(eq(icpProfiles.organizationId, org), eq(icpProfiles.status, "active")));
  if (!profiles.length) return [];
  const signalRows = await tx.select().from(signals).where(and(eq(signals.organizationId, org), eq(signals.accountId, accountId)));
  const evidence = signalRows.length
    ? await tx.select({ signalId: signalEvidence.signalId, n: sql<number>`count(*)::int` }).from(signalEvidence)
        .where(and(eq(signalEvidence.organizationId, org), inArray(signalEvidence.signalId, signalRows.map((s) => s.id)))).groupBy(signalEvidence.signalId)
    : [];
  const people = await tx.select({ id: contacts.id, jobTitle: contacts.jobTitle, verification: contacts.verificationStatus, confidence: contacts.confidence })
    .from(accountContacts).innerJoin(contacts, eq(contacts.id, accountContacts.contactId))
    .where(and(eq(accountContacts.organizationId, org), eq(accountContacts.accountId, accountId), isNull(contacts.deletedAt)));
  const replyRows = await tx.select({ category: replies.category }).from(replies).where(and(eq(replies.organizationId, org), eq(replies.accountId, accountId)));
  const meetingRows = await tx.select({ id: meetings.id }).from(meetings).where(and(eq(meetings.organizationId, org), eq(meetings.accountId, accountId)));
  const positive = replyRows.filter((r) => ["positive_interest", "meeting_request", "information_request"].includes(r.category)).length;

  const results = profiles.map(({ version, serviceId }) => {
    const common = {
      serviceId,
      account: { countryCode: account.countryCode, industry: account.industry, employeeBand: account.employeeBand, technologies: account.technologies, status: account.status, domain: account.primaryDomain, dataConfidence: account.dataConfidence },
      signals: signalRows.map((s) => ({ id: s.id, type: s.signalType, status: s.status, confidence: s.confidence, strength: s.strength, eventDate: s.eventDate, detectedAt: s.detectedAt, expiresAt: s.expiresAt, relevantServiceIds: s.relevantServiceIds, evidenceCount: evidence.find((x) => x.signalId === s.id)?.n ?? 0 })),
      contacts: people,
      engagement: { positiveReplies: positive, otherReplies: replyRows.length - positive, meetings: meetingRows.length },
      now,
    };
    const icpBase = { markets: version.markets, industries: version.industries, employeeBands: version.employeeBands, personas: version.personas, technologyIndicators: version.technologyIndicators, signalCategories: version.signalCategories, exclusions: version.exclusions };
    return {
      versionId: version.id,
      result: version.scoringConfig
        ? computeScoreV2({ ...common, icp: { ...icpBase, weights: version.scoringConfig.weights, thresholds: version.scoringConfig.thresholds } })
        : computeScore({ ...common, icp: { ...icpBase, weights: version.scoringWeights } }),
    };
  });
  const winner = [...results].sort((a, b) => Number(a.result.excluded) - Number(b.result.excluded) || b.result.total - a.result.total || a.versionId.localeCompare(b.versionId))[0]!;
  const [current] = await tx.select().from(scoreSnapshots)
    .where(and(eq(scoreSnapshots.organizationId, org), eq(scoreSnapshots.accountId, accountId), eq(scoreSnapshots.isLatest, true)))
    .orderBy(desc(scoreSnapshots.createdAt)).limit(1);
  if (current?.inputHash === winner.result.inputHash) return results.map((r) => r.result);
  await tx.update(scoreSnapshots).set({ isLatest: false }).where(and(eq(scoreSnapshots.organizationId, org), eq(scoreSnapshots.accountId, accountId)));
  const r = winner.result;
  // A manual override stays in force until someone releases it: a recomputation must not silently discard it.
  const [override] = await tx.select().from(scoreOverrides)
    .where(and(eq(scoreOverrides.organizationId, org), eq(scoreOverrides.accountId, accountId), isNull(scoreOverrides.releasedAt)))
    .orderBy(desc(scoreOverrides.createdAt)).limit(1);
  await tx.insert(scoreSnapshots).values({
    organizationId: org, accountId, contactId: r.bestContactId, icpVersionId: winner.versionId, scoreVersion: r.version,
    totalScore: override ? override.overrideScore : r.total, confidence: r.confidence, label: override ? override.overrideLabel : r.label,
    excluded: r.excluded || override?.overrideLabel === "Disqualified", dimensions: r.dimensions,
    explanation: override ? overrideExplanation(override, r.total) : r.explanation, evidenceIds: r.evidenceIds, inputHash: r.inputHash,
    computedScore: override ? r.total : null, overrideId: override?.id ?? null, createdAt: now,
  });
  return results.map((x) => x.result);
}

export async function rescoreAll(ctx: Ctx): Promise<{ scored: number }> {
  authorize(ctx, "agent:run");
  const ids = await withTenant(ctx.organizationId, (tx) =>
    tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), isNull(accounts.deletedAt))).limit(500));
  for (const { id } of ids) await withTenant(ctx.organizationId, (tx) => scoreAccount(tx, ctx.organizationId, id));
  return { scored: ids.length };
}

export type LeadFilter = { service?: string; minScore?: number; country?: string; owner?: string; signal?: string; eligibility?: "ready" | "blocked"; stage?: string };

/** Work items derived from account scores. Leads are a view over accounts and contacts, not copies of them. */
export async function listLeads(ctx: Ctx, filter: LeadFilter) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const result = await tx.execute(sql`
      select a.id as "accountId", a.legal_name as account, a.country_code as country, s.total_score as score, s.label, s.confidence::float as confidence, s.explanation, s.excluded,
        so.id as "serviceId", so.name as service, c.id as "contactId", c.full_name as contact, c.job_title as "jobTitle", u.display_name as owner, a.owner_user_id as "ownerId",
        (select count(*)::int from buying_signals b where b.account_id = a.id and b.status = 'accepted' and b.expires_at > now()) as signals,
        (select string_agg(distinct b.signal_type, ',') from buying_signals b where b.account_id = a.id and b.status = 'accepted' and b.expires_at > now()) as "signalTypes",
        (select o.stage::text from opportunities o where o.account_id = a.id order by o.updated_at desc limit 1) as stage,
        (c.id is not null and c.verification_status in ('verified','provider_reported') and c.business_email is not null
          and exists (select 1 from contact_eligibility_records e where e.contact_id = c.id and e.review_status = 'approved' and e.market_code = c.country_code)
          and not exists (select 1 from suppression_entries x where x.contact_id = c.id)) as ready
      from lead_score_snapshots s
      join target_accounts a on a.id = s.account_id and a.deleted_at is null
      join icp_profile_versions v on v.id = s.icp_profile_version_id
      join icp_profiles p on p.id = v.icp_profile_id
      join service_offerings so on so.id = p.service_offering_id
      left join contacts c on c.id = s.contact_id and c.deleted_at is null
      left join users u on u.id = a.owner_user_id
      where s.is_latest and s.organization_id = ${ctx.organizationId}
      order by s.excluded, s.total_score desc, a.id limit 500`);
    const rows = (result as unknown as { rows?: LeadRow[] }).rows ?? (result as unknown as LeadRow[]);
    return rows
      .map((r) => ({ ...r, ready: r.ready && !r.excluded, contact: can(ctx.role, "contact:read_pii") ? r.contact : (r.contact?.split(" ")[0] ?? null) }))
      .filter((r) => (!filter.service || r.serviceId === filter.service) && (filter.minScore === undefined || r.score >= filter.minScore) && (!filter.country || r.country === filter.country)
        && (!filter.owner || r.ownerId === filter.owner) && (!filter.signal || r.signalTypes?.split(",").includes(filter.signal)) && (!filter.stage || r.stage === filter.stage)
        && (!filter.eligibility || r.ready === (filter.eligibility === "ready")));
  });
}

export type LeadRow = {
  accountId: string; account: string; country: string | null; score: number; label: string; confidence: number; explanation: string; excluded: boolean; serviceId: string; service: string;
  contactId: string | null; contact: string | null; jobTitle: string | null; owner: string | null; ownerId: string | null; signals: number; signalTypes: string | null; stage: string | null; ready: boolean;
};

export const overrideScoreInput = z.object({
  score: z.coerce.number().int().min(0).max(100),
  label: z.enum(["Sales-ready", "MQL / Qualified", "Nurture", "Research", "Disqualified", "Priority", "Qualified for review", "Nurture / monitor", "Low priority"]),
  disqualificationReason: z.string().trim().max(300).optional(),
  reason: z.string().trim().min(3, "Give a reason").max(500),
});

const overrideExplanation = (o: { overrideScore: number; overrideLabel: string; reason: string; disqualificationReason: string | null }, computed: number): string =>
  `Manual override (${o.overrideScore}/100, ${o.overrideLabel}; rules computed ${computed}): ${o.reason}${o.disqualificationReason ? ` [Disqualified: ${o.disqualificationReason}]` : ""}`;

export async function overrideAccountScore(ctx: Ctx, accountId: string, input: z.infer<typeof overrideScoreInput>): Promise<void> {
  authorize(ctx, "account:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [latest] = await tx.select().from(scoreSnapshots)
      .where(and(eq(scoreSnapshots.organizationId, ctx.organizationId), eq(scoreSnapshots.accountId, accountId), eq(scoreSnapshots.isLatest, true)))
      .orderBy(desc(scoreSnapshots.createdAt)).limit(1).for("update");
    if (!latest) throw notFound("Latest score snapshot");
    const computed = latest.computedScore ?? latest.totalScore;
    // Only one override is in force at a time; the earlier one stays in the audit trail as released.
    await tx.update(scoreOverrides).set({ releasedAt: new Date(), releasedBy: ctx.userId })
      .where(and(eq(scoreOverrides.organizationId, ctx.organizationId), eq(scoreOverrides.accountId, accountId), isNull(scoreOverrides.releasedAt)));
    const [created] = await tx.insert(scoreOverrides).values({
      organizationId: ctx.organizationId, accountId, snapshotId: latest.id, previousScore: computed, overrideScore: input.score,
      previousLabel: latest.label, overrideLabel: input.label, disqualificationReason: input.disqualificationReason, reason: input.reason, overriddenBy: ctx.userId,
    }).returning();
    await tx.update(scoreSnapshots).set({
      totalScore: input.score, label: input.label, excluded: input.label === "Disqualified" ? true : latest.excluded,
      computedScore: computed, overrideId: created!.id, explanation: overrideExplanation(created!, computed),
    }).where(eq(scoreSnapshots.id, latest.id));
    await audit(tx, ctx, { action: "score.overridden", objectType: "account", objectId: accountId, reason: input.reason, details: { computed, to: input.score, label: input.label } });
  });
}

/** Ends the override and recomputes the score from the rules. */
export async function releaseScoreOverride(ctx: Ctx, accountId: string, reason: string): Promise<void> {
  authorize(ctx, "account:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const released = await tx.update(scoreOverrides).set({ releasedAt: new Date(), releasedBy: ctx.userId })
      .where(and(eq(scoreOverrides.organizationId, ctx.organizationId), eq(scoreOverrides.accountId, accountId), isNull(scoreOverrides.releasedAt))).returning({ id: scoreOverrides.id });
    if (!released.length) throw notFound("Active override");
    await tx.update(scoreSnapshots).set({ isLatest: false }).where(and(eq(scoreSnapshots.organizationId, ctx.organizationId), eq(scoreSnapshots.accountId, accountId)));
    await scoreAccount(tx, ctx.organizationId, accountId);
    await audit(tx, ctx, { action: "score.override_released", objectType: "account", objectId: accountId, reason });
  });
}

export async function listScoreOverrides(ctx: Ctx, accountId: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ override: scoreOverrides, actor: users.displayName }).from(scoreOverrides)
      .leftJoin(users, eq(users.id, scoreOverrides.overriddenBy))
      .where(and(eq(scoreOverrides.organizationId, ctx.organizationId), eq(scoreOverrides.accountId, accountId)))
      .orderBy(desc(scoreOverrides.createdAt)).limit(20));
}

export function explainScoreDelta(current: { totalScore: number; dimensions: { key: string; label: string; points: number }[] }, previous?: { totalScore: number; dimensions: { key: string; label: string; points: number }[] } | null): string {
  if (!previous) return "Initial score calculation.";
  const diff = current.totalScore - previous.totalScore;
  if (diff === 0) return "Score unchanged from previous snapshot.";
  const changes = current.dimensions.map((d) => {
    const prev = previous.dimensions.find((p) => p.key === d.key)?.points ?? 0;
    const delta = d.points - prev;
    return delta !== 0 ? `${d.label} (${delta > 0 ? `+${delta}` : delta})` : null;
  }).filter((x): x is string => Boolean(x));
  return `${diff > 0 ? `+${diff}` : diff} pts vs prior snapshot${changes.length ? `: ${changes.join(", ")}` : "."}`;
}
