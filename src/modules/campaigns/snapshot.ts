import { and, desc, eq, isNull } from "drizzle-orm";
import { accountContacts, accounts, campaignExperiments, campaigns, contacts, eligibilityRecords, outreachMessages, scoreSnapshots, type OrgSettings } from "@/db/schema";
import type { Tx } from "@/db/tenant";
import { hashObject } from "@/lib/crypto";
import { contactReasons, POLICY_VERSION, type Reason } from "@/modules/governance/eligibility";
import { emailHash, isSuppressed } from "@/modules/governance/suppression";
import { personaMatch } from "@/modules/scoring/engine";
import { currentRevision } from "@/modules/content/service";

export type Campaign = typeof campaigns.$inferSelect;

/** Everything whose change must invalidate an approval, except the audience (hashed separately). */
export async function materialSnapshot(tx: Tx, campaign: Campaign, settings: OrgSettings) {
  const steps = [];
  for (const s of [...campaign.channelConfig.steps].sort((a, b) => a.stepNumber - b.stepNumber)) {
    const { asset, revision } = await currentRevision(tx, campaign.organizationId, s.contentAssetId);
    steps.push({ stepNumber: s.stepNumber, delayDays: s.delayDays, contentAssetId: asset.id, revisionId: revision.id, version: revision.version, subject: revision.subject, body: revision.body, approved: revision.approvedAt !== null });
  }
  // An A/B experiment changes what recipients receive, so its variants are part of what an approver signs off.
  // Only static fields are hashed: concluding an experiment must not void the approval of a running campaign.
  const [exp] = await tx.select().from(campaignExperiments)
    .where(and(eq(campaignExperiments.organizationId, campaign.organizationId), eq(campaignExperiments.campaignId, campaign.id)))
    .orderBy(desc(campaignExperiments.createdAt), desc(campaignExperiments.id)).limit(1);
  let experiment: { id: string; variants: { key: string; splitPercent: number; contentAssetId: string; revisionId: string; approved: boolean }[] } | undefined;
  if (exp) {
    const variants = [];
    for (const v of exp.variants) {
      const { revision } = await currentRevision(tx, campaign.organizationId, v.contentAssetId);
      variants.push({ key: v.key, splitPercent: v.splitPercent, contentAssetId: v.contentAssetId, revisionId: revision.id, approved: revision.approvedAt !== null });
    }
    experiment = { id: exp.id, variants };
  }
  return {
    experiment,
    objective: campaign.objective, serviceOfferingId: campaign.serviceOfferingId, icpVersionId: campaign.icpVersionId, timezone: campaign.timezone,
    budgetLimit: campaign.budgetLimit, currency: campaign.currency, channel: campaign.channelConfig, audienceDefinition: campaign.audienceDefinition, steps,
    sender: { name: settings.senderName, email: settings.senderEmail, footer: settings.postalFooter },
    policy: { version: POLICY_VERSION, allowedMarkets: [...settings.allowedMarkets].sort(), dailyCap: settings.dailySendCap, weeklyContactCap: settings.contactFrequencyCapPerWeek },
  };
}

export const versionHash = (material: unknown, audienceHash: string): string => hashObject({ material: hashObject(material), audienceHash });

export type AudienceCandidate = {
  accountId: string; accountName: string; contactId: string; contactName: string; jobTitle: string | null; countryCode: string | null;
  score: number; emailHash: string | null; included: boolean; reasons: Reason[];
};

/** Estimates the audience. Eligibility is re-evaluated immediately before every send. */
export async function buildAudience(tx: Tx, campaign: Campaign, settings: OrgSettings): Promise<AudienceCandidate[]> {
  const org = campaign.organizationId;
  const rows = await tx.select({ account: accounts, contact: contacts, score: scoreSnapshots.totalScore, excluded: scoreSnapshots.excluded })
    .from(accountContacts)
    .innerJoin(accounts, eq(accounts.id, accountContacts.accountId))
    .innerJoin(contacts, eq(contacts.id, accountContacts.contactId))
    .innerJoin(scoreSnapshots, and(eq(scoreSnapshots.accountId, accounts.id), eq(scoreSnapshots.isLatest, true)))
    .where(and(eq(accountContacts.organizationId, org), isNull(accounts.deletedAt), isNull(contacts.deletedAt)))
    .limit(2000);
  const basis = await tx.select().from(eligibilityRecords).where(and(eq(eligibilityRecords.organizationId, org), eq(eligibilityRecords.reviewStatus, "approved")));
  const bounced = new Set((await tx.select({ id: outreachMessages.contactId }).from(outreachMessages).where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.status, "bounced")))).map((r) => r.id));
  const seen = new Set<string>();
  const out: AudienceCandidate[] = [];
  for (const r of rows.sort((a, b) => b.score - a.score || a.contact.id.localeCompare(b.contact.id))) {
    if (seen.has(r.contact.id)) continue;
    if (r.score < campaign.audienceDefinition.minScore) continue;
    if (campaign.audienceDefinition.personas.length && personaMatch(r.contact.jobTitle, campaign.audienceDefinition.personas) === 0) continue;
    seen.add(r.contact.id);
    const reasons = contactReasons({
      email: r.contact.businessEmail, deleted: false, verification: r.contact.verificationStatus, countryCode: r.contact.countryCode,
      accountStatus: r.excluded ? "excluded" : r.account.status, allowedMarkets: settings.allowedMarkets, campaignMarkets: campaign.channelConfig.markets,
      approvedBasisMarkets: basis.filter((b) => b.contactId === r.contact.id).map((b) => b.marketCode),
      suppressed: await isSuppressed(tx, org, r.contact), hasHardBounce: bounced.has(r.contact.id),
    });
    out.push({
      accountId: r.account.id, accountName: r.account.legalName, contactId: r.contact.id, contactName: r.contact.fullName, jobTitle: r.contact.jobTitle,
      countryCode: r.contact.countryCode, score: r.score, emailHash: r.contact.businessEmail ? emailHash(r.contact.businessEmail) : null, included: reasons.length === 0, reasons,
    });
  }
  return out;
}
