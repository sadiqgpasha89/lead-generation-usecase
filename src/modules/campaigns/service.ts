import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accounts, approvals, audienceMembers, campaigns, campaignVersions, contacts, icpProfiles, icpVersions, organizations, outreachMessages, serviceOfferings, users,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { hashObject, sha256 } from "@/lib/crypto";
import { blocked, conflict, invalid, notFound, AppError } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { POLICY_VERSION } from "@/modules/governance/eligibility";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { missingIcpFields } from "@/modules/icp/service";
import { invalidateCampaign } from "./invalidate";
import { buildAudience, materialSnapshot, versionHash, type Campaign } from "./snapshot";

const hour = z.coerce.number().int().min(0).max(24);
export const campaignInput = z.object({
  name: z.string().trim().min(3).max(150),
  objective: z.string().trim().min(10).max(1000),
  serviceOfferingId: z.uuid(),
  icpVersionId: z.uuid(),
  markets: z.array(z.string().trim().toUpperCase().length(2)).min(1, "Select at least one market").max(20),
  minScore: z.coerce.number().int().min(0).max(100).default(40),
  personas: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  dailyCap: z.coerce.number().int().min(1).max(500).default(20),
  sendWindowStartHour: hour.default(9),
  sendWindowEndHour: hour.default(17),
  businessDaysOnly: z.boolean().default(true),
  budgetLimit: z.coerce.number().nonnegative().max(10_000_000).optional(),
  currency: z.string().trim().toUpperCase().length(3).optional(),
  steps: z.array(z.object({ contentAssetId: z.uuid(), delayDays: z.coerce.number().int().min(0).max(60) })).min(1, "Add at least one sequence step").max(5),
}).refine((v) => v.sendWindowEndHour > v.sendWindowStartHour, { message: "Send window must end after it starts", path: ["sendWindowEndHour"] });
export type CampaignInput = z.infer<typeof campaignInput>;

export async function loadCampaign(tx: Tx, organizationId: string, id: string, lock = false): Promise<Campaign> {
  const query = tx.select().from(campaigns).where(and(eq(campaigns.organizationId, organizationId), eq(campaigns.id, id)));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound("Campaign");
  return row;
}

export async function saveCampaign(ctx: Ctx, input: CampaignInput, campaignId?: string): Promise<{ id: string }> {
  authorize(ctx, "campaign:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [icp] = await tx.select({ version: icpVersions, profile: icpProfiles }).from(icpVersions).innerJoin(icpProfiles, eq(icpProfiles.id, icpVersions.icpProfileId))
      .where(and(eq(icpVersions.organizationId, org), eq(icpVersions.id, input.icpVersionId)));
    if (!icp) throw notFound("ICP version");
    if (icp.profile.serviceOfferingId !== input.serviceOfferingId) throw invalid("The ICP belongs to a different service.");
    if (!icp.version.approvedAt) throw invalid("Use an activated ICP version.");
    const settings = (await readSettings(tx, org)).settings;
    for (const step of input.steps) {
      const { currentRevision } = await import("@/modules/content/service");
      const { asset } = await currentRevision(tx, org, step.contentAssetId);
      if (asset.serviceOfferingId !== input.serviceOfferingId) throw invalid("Every content step must belong to the campaign's service.");
    }
    const values = {
      name: input.name, objective: input.objective, serviceOfferingId: input.serviceOfferingId, icpVersionId: input.icpVersionId,
      budgetLimit: input.budgetLimit ?? null, currency: input.currency ?? null,
      channelConfig: {
        channel: "email" as const, senderEmail: settings.senderEmail, senderName: settings.senderName, dailyCap: input.dailyCap,
        sendWindowStartHour: input.sendWindowStartHour, sendWindowEndHour: input.sendWindowEndHour, businessDaysOnly: input.businessDaysOnly, markets: input.markets,
        steps: input.steps.map((s, i) => ({ stepNumber: i + 1, delayDays: i === 0 ? 0 : s.delayDays, contentAssetId: s.contentAssetId })),
      },
      audienceDefinition: { minScore: input.minScore, personas: input.personas },
    };
    if (!campaignId) {
      const [row] = await tx.insert(campaigns).values({ ...values, organizationId: org, ownerUserId: ctx.userId, createdBy: ctx.userId }).returning({ id: campaigns.id });
      await audit(tx, ctx, { action: "campaign.created", objectType: "campaign", objectId: row!.id });
      return row!;
    }
    const current = await loadCampaign(tx, org, campaignId, true);
    if (["completed", "cancelled"].includes(current.status)) throw conflict("A finished campaign cannot be edited.");
    const material = (c: typeof values) => hashObject([c.objective, c.serviceOfferingId, c.icpVersionId, c.channelConfig, c.audienceDefinition, c.budgetLimit, c.currency]);
    const changed = material(values) !== material({ ...values, objective: current.objective, serviceOfferingId: current.serviceOfferingId, icpVersionId: current.icpVersionId, channelConfig: current.channelConfig, audienceDefinition: current.audienceDefinition, budgetLimit: current.budgetLimit, currency: current.currency });
    await tx.update(campaigns).set(values).where(eq(campaigns.id, campaignId));
    if (changed) await invalidateCampaign(tx, ctx, campaignId, "Campaign configuration changed.");
    await audit(tx, ctx, { action: "campaign.updated", objectType: "campaign", objectId: campaignId, details: { material: changed } });
    return { id: campaignId };
  });
}

export async function previewAudience(ctx: Ctx, campaignId: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const campaign = await loadCampaign(tx, ctx.organizationId, campaignId);
    return buildAudience(tx, campaign, (await readSettings(tx, ctx.organizationId)).settings);
  });
}

/** Freezes an immutable version (content, configuration, audience, policy) and requests approval of its hash. */
export async function submitCampaign(ctx: Ctx, campaignId: string): Promise<{ approvalId: string; version: number }> {
  authorize(ctx, "campaign:submit");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const campaign = await loadCampaign(tx, org, campaignId, true);
    if (campaign.status !== "draft") throw conflict("Only draft campaigns can be submitted.");
    const settings = (await readSettings(tx, org)).settings;
    const material = await materialSnapshot(tx, campaign, settings);
    const audience = await buildAudience(tx, campaign, settings);
    const included = audience.filter((a) => a.included);
    const [icp] = await tx.select().from(icpVersions).where(eq(icpVersions.id, campaign.icpVersionId));
    const [service] = await tx.select().from(serviceOfferings).where(eq(serviceOfferings.id, campaign.serviceOfferingId));
    const problems = [
      ...missingIcpFields(icp!).map((f) => `ICP is missing ${f}.`),
      ...(service!.status === "active" ? [] : ["The service offering is not approved."]),
      ...material.steps.filter((s) => !s.approved).map((s) => `Step ${s.stepNumber} content is not approved.`),
      ...(material.experiment?.variants ?? []).filter((v) => !v.approved).map((v) => `A/B variant ${v.key} content is not approved.`),
      ...campaign.channelConfig.markets.filter((m) => !settings.allowedMarkets.includes(m)).map((m) => `Market ${m} is not enabled by organization policy.`),
      ...(settings.senderVerified ? [] : ["The sender identity is not verified."]),
      ...(settings.postalFooter.trim() ? [] : ["The sender identification footer is empty."]),
      ...(included.length ? [] : ["No eligible recipients."]),
    ];
    if (problems.length) throw blocked("The campaign is not ready for approval.", problems);
    const version = campaign.activeVersion + 1;
    const audienceHash = hashObject(included.map((a) => [a.contactId, a.emailHash]).sort());
    const hash = versionHash(material, audienceHash);
    const [row] = await tx.insert(campaignVersions).values({
      organizationId: org, campaignId, version, configSnapshot: { ...material, audience: included.map((a) => ({ contactId: a.contactId, emailHash: a.emailHash })) },
      contentHash: hashObject(material.steps), audienceHash, versionHash: hash, policyVersion: POLICY_VERSION, createdBy: ctx.userId,
    }).returning({ id: campaignVersions.id });
    await tx.insert(audienceMembers).values(audience.map((a) => ({
      organizationId: org, campaignId, campaignVersionId: row!.id, accountId: a.accountId, contactId: a.contactId,
      eligibilityStatus: a.included ? "included" : "excluded", exclusionReason: a.reasons.map((r) => r.code).join(", ") || null,
    })));
    await tx.update(approvals).set({ status: "stale" }).where(and(eq(approvals.objectId, campaignId), inArray(approvals.status, ["pending", "approved"])));
    const flags = [
      ...(version === 1 ? ["First activation of this campaign"] : ["Changed version of an existing campaign"]),
      ...(campaign.budgetLimit ? [`Budget ${campaign.currency ?? ""} ${campaign.budgetLimit}`] : []),
      `Sender ${settings.senderEmail}`,
    ];
    const [approval] = await tx.insert(approvals).values({
      organizationId: org, objectType: "campaign", objectId: campaignId, objectVersionHash: hash, requestedBy: ctx.userId,
      riskSummary: { audienceSize: included.length, excluded: audience.length - included.length, flags, campaignVersion: version },
      expiresAt: new Date(Date.now() + 14 * 86_400_000),
    }).returning({ id: approvals.id });
    await tx.update(campaigns).set({ status: "in_review", activeVersion: version }).where(eq(campaigns.id, campaignId));
    await audit(tx, ctx, { action: "campaign.submitted", objectType: "campaign", objectId: campaignId, details: { version, audience: included.length } });
    return { approvalId: approval!.id, version };
  });
}

/** Returns the current approved version if, and only if, an unexpired approval still matches present state. */
export async function validApproval(tx: Tx, campaign: Campaign, now = new Date()) {
  const [version] = await tx.select().from(campaignVersions).where(and(eq(campaignVersions.campaignId, campaign.id), eq(campaignVersions.version, campaign.activeVersion)));
  if (!version) return null;
  const [approval] = await tx.select().from(approvals)
    .where(and(eq(approvals.organizationId, campaign.organizationId), eq(approvals.objectId, campaign.id), eq(approvals.status, "approved"))).orderBy(desc(approvals.decidedAt)).limit(1);
  if (!approval || approval.expiresAt <= now) return null;
  const settings = (await readSettings(tx, campaign.organizationId)).settings;
  const current = versionHash(await materialSnapshot(tx, campaign, settings), version.audienceHash);
  return current === approval.objectVersionHash && current === version.versionHash ? { version, approval } : null;
}

export const decisionInput = z.object({ decision: z.enum(["approved", "rejected", "changes_requested"]), reason: z.string().trim().min(3).max(500) });

export async function decideApproval(ctx: Ctx, approvalId: string, input: z.infer<typeof decisionInput>): Promise<void> {
  authorize(ctx, "campaign:approve");
  const stale = await withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [approval] = await tx.select().from(approvals).where(and(eq(approvals.organizationId, org), eq(approvals.id, approvalId))).for("update");
    if (!approval) throw notFound("Approval");
    if (approval.status !== "pending") throw conflict(`This request is already ${approval.status.replace("_", " ")}.`);
    const settings = (await readSettings(tx, org)).settings;
    if (approval.requestedBy === ctx.userId && !settings.allowSelfApproval) throw new AppError("FORBIDDEN", "You cannot approve your own request.");
    const campaign = await loadCampaign(tx, org, approval.objectId, true);
    const [version] = await tx.select().from(campaignVersions).where(and(eq(campaignVersions.campaignId, campaign.id), eq(campaignVersions.version, campaign.activeVersion)));
    const current = version ? versionHash(await materialSnapshot(tx, campaign, settings), version.audienceHash) : null;
    if (approval.expiresAt <= new Date() || current !== approval.objectVersionHash) {
      await tx.update(approvals).set({ status: approval.expiresAt <= new Date() ? "expired" : "stale" }).where(eq(approvals.id, approvalId));
      await tx.update(campaigns).set({ status: "draft" }).where(eq(campaigns.id, campaign.id));
      return true; // commit the status change, then report the conflict
    }
    await tx.update(approvals).set({ status: input.decision, approverUserId: ctx.userId, decisionReason: input.reason, decidedAt: new Date() }).where(eq(approvals.id, approvalId));
    await tx.update(campaigns).set({ status: input.decision === "approved" ? "approved" : "draft" }).where(eq(campaigns.id, campaign.id));
    await audit(tx, ctx, { action: `campaign.${input.decision}`, objectType: "campaign", objectId: campaign.id, reason: input.reason, details: { hash: approval.objectVersionHash.slice(0, 16), version: campaign.activeVersion } });
    return false;
  });
  if (stale) throw new AppError("APPROVAL_REQUIRED", "The campaign changed or the request expired. Submit it again.");
}

const DAY_SECONDS = 86_400;

/** Deterministic, stable split: the same recipient always lands in the same variant, whatever order messages are created in. */
export function assignVariant<V extends { splitPercent: number }>(experiment: { id: string; variants: V[] }, contactId: string): V {
  const bucket = parseInt(sha256(`${experiment.id}:${contactId}`).slice(0, 8), 16) % 100;
  const [a, b] = experiment.variants as [V, V];
  return bucket < a.splitPercent ? a : b;
}

/** Activates an approved campaign by writing one idempotent send intent per recipient and step. */
export async function activateCampaign(ctx: Ctx, campaignId: string, now = new Date()): Promise<{ queued: number }> {
  authorize(ctx, "campaign:activate");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const campaign = await loadCampaign(tx, org, campaignId, true);
    if (campaign.status !== "approved") throw new AppError("APPROVAL_REQUIRED", "Only an approved campaign can be activated.");
    const settings = (await readSettings(tx, org)).settings;
    if (settings.outboundPaused) throw blocked("Outbound is paused. Resume it before activating campaigns.");
    const ok = await validApproval(tx, campaign, now);
    if (!ok) throw new AppError("APPROVAL_REQUIRED", "No current approval matches this campaign version.");
    const members = await tx.select().from(audienceMembers).where(and(eq(audienceMembers.campaignVersionId, ok.version.id), eq(audienceMembers.eligibilityStatus, "included")));
    const material = await materialSnapshot(tx, campaign, settings);
    const secondsPerDay = settings.demo && settings.secondsPerSequenceDay ? settings.secondsPerSequenceDay : DAY_SECONDS;
    let offset = 0;
    const rows = material.steps.flatMap((step) => {
      offset += step.delayDays;
      const scheduledAt = new Date(now.getTime() + offset * secondsPerDay * 1000);
      return members.map((m) => ({
        organizationId: org, campaignId, campaignVersionId: ok.version.id, stepNumber: step.stepNumber,
        contentRevisionId: step.stepNumber === 1 && material.experiment ? assignVariant(material.experiment, m.contactId).revisionId : step.revisionId,
        accountId: m.accountId, contactId: m.contactId,
        idempotencyKey: `${org}:${campaignId}:v${ok.version.version}:s${step.stepNumber}:${m.contactId}`, scheduledAt,
      }));
    });
    const inserted = rows.length ? await tx.insert(outreachMessages).values(rows).onConflictDoNothing().returning({ id: outreachMessages.id }) : [];
    await tx.update(campaigns).set({ status: "active" }).where(eq(campaigns.id, campaignId));
    await audit(tx, ctx, { action: "campaign.activated", objectType: "campaign", objectId: campaignId, details: { queued: inserted.length, version: ok.version.version } });
    return { queued: inserted.length };
  });
}

export async function changeCampaignState(ctx: Ctx, campaignId: string, action: "pause" | "resume" | "cancel", reason: string): Promise<void> {
  authorize(ctx, action === "resume" ? "campaign:activate" : "campaign:pause");
  await withTenant(ctx.organizationId, async (tx) => {
    const campaign = await loadCampaign(tx, ctx.organizationId, campaignId, true);
    if (action === "pause") {
      if (campaign.status !== "active") throw conflict("Only an active campaign can be paused.");
      await tx.update(campaigns).set({ status: "paused" }).where(eq(campaigns.id, campaignId));
    } else if (action === "resume") {
      if (campaign.status !== "paused") throw conflict("Only a paused campaign can be resumed.");
      if (!(await validApproval(tx, campaign))) throw new AppError("APPROVAL_REQUIRED", "The approval is no longer valid. Edit and resubmit the campaign.");
      await tx.update(campaigns).set({ status: "active" }).where(eq(campaigns.id, campaignId));
    } else {
      if (["completed", "cancelled"].includes(campaign.status)) throw conflict("This campaign is already finished.");
      await invalidateCampaign(tx, ctx, campaignId, "Campaign cancelled.");
      await tx.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, campaignId));
    }
    await audit(tx, ctx, { action: `campaign.${action}`, objectType: "campaign", objectId: campaignId, reason });
  });
}

export async function setRecipientPaused(ctx: Ctx, campaignId: string, contactId: string, paused: boolean): Promise<void> {
  authorize(ctx, "campaign:pause");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(audienceMembers).set({ paused }).where(and(eq(audienceMembers.organizationId, ctx.organizationId), eq(audienceMembers.campaignId, campaignId), eq(audienceMembers.contactId, contactId))).returning({ id: audienceMembers.id });
    if (!rows.length) throw notFound("Recipient");
    await audit(tx, ctx, { action: paused ? "recipient.paused" : "recipient.resumed", objectType: "contact", objectId: contactId });
  });
}

export async function listCampaigns(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({
      campaign: campaigns, serviceName: serviceOfferings.name, owner: users.displayName,
      sent: sql<number>`(select count(*)::int from outreach_messages m where m.campaign_id = ${campaigns}.id and m.sent_at is not null)`,
      replies: sql<number>`(select count(*)::int from replies r where r.campaign_id = ${campaigns}.id)`,
    }).from(campaigns).innerJoin(serviceOfferings, eq(serviceOfferings.id, campaigns.serviceOfferingId)).leftJoin(users, eq(users.id, campaigns.ownerUserId))
      .where(eq(campaigns.organizationId, ctx.organizationId)).orderBy(desc(campaigns.createdAt)).limit(100));
}

export async function getCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const campaign = await loadCampaign(tx, org, id);
    const settings = (await readSettings(tx, org)).settings;
    const material = await materialSnapshot(tx, campaign, settings);
    const [service] = await tx.select({ name: serviceOfferings.name }).from(serviceOfferings).where(eq(serviceOfferings.id, campaign.serviceOfferingId));
    const [icp] = await tx.select({ version: icpVersions.version, name: icpProfiles.name }).from(icpVersions).innerJoin(icpProfiles, eq(icpProfiles.id, icpVersions.icpProfileId)).where(eq(icpVersions.id, campaign.icpVersionId));
    const history = await tx.select({ approval: approvals, approver: users.displayName }).from(approvals).leftJoin(users, eq(users.id, approvals.approverUserId))
      .where(and(eq(approvals.organizationId, org), eq(approvals.objectId, id))).orderBy(desc(approvals.createdAt));
    const estimate = await buildAudience(tx, campaign, settings);
    const statusCounts = await tx.select({ status: outreachMessages.status, n: sql<number>`count(*)::int` }).from(outreachMessages).where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.campaignId, id))).groupBy(outreachMessages.status);
    return { campaign, material, serviceName: service!.name, icp: icp!, approvals: history, audience: estimate, statusCounts, approvalCurrent: Boolean(await validApproval(tx, campaign)), settings };
  });
}

export async function listApprovals(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const rows = await tx.select({ approval: approvals, campaignName: campaigns.name, campaignId: campaigns.id, requester: users.displayName }).from(approvals)
      .innerJoin(campaigns, eq(campaigns.id, approvals.objectId)).leftJoin(users, eq(users.id, approvals.requestedBy))
      .where(eq(approvals.organizationId, org)).orderBy(sql`case when ${approvals.status} = 'pending' then 0 else 1 end`, desc(approvals.createdAt)).limit(50);
    const result = [];
    for (const row of rows) {
      let preview: { subject: string; body: string; stepNumber: number }[] = [];
      let recipients: { name: string; account: string; status: string; reason: string | null }[] = [];
      if (row.approval.status === "pending") {
        const [v] = await tx.select().from(campaignVersions).where(and(eq(campaignVersions.campaignId, row.campaignId), eq(campaignVersions.versionHash, row.approval.objectVersionHash))).orderBy(desc(campaignVersions.version)).limit(1);
        if (v) {
          preview = (v.configSnapshot.steps ?? []) as typeof preview;
          recipients = await tx.select({ name: contacts.fullName, account: accounts.legalName, status: audienceMembers.eligibilityStatus, reason: audienceMembers.exclusionReason }).from(audienceMembers)
            .innerJoin(contacts, eq(contacts.id, audienceMembers.contactId)).innerJoin(accounts, eq(accounts.id, audienceMembers.accountId))
            .where(eq(audienceMembers.campaignVersionId, v.id)).orderBy(desc(audienceMembers.eligibilityStatus), asc(accounts.legalName)).limit(100);
        }
      }
      result.push({ ...row, preview, recipients });
    }
    return result;
  });
}

export async function pendingApprovalCount(ctx: Ctx): Promise<number> {
  return withTenant(ctx.organizationId, async (tx) => {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(approvals).where(and(eq(approvals.organizationId, ctx.organizationId), eq(approvals.status, "pending")));
    return r?.n ?? 0;
  });
}

export async function campaignOptions(ctx: Ctx) {
  authorize(ctx, "campaign:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const services = await tx.select({ id: serviceOfferings.id, name: serviceOfferings.name }).from(serviceOfferings).where(and(eq(serviceOfferings.organizationId, org), eq(serviceOfferings.status, "active")));
    const icps = await tx.select({ versionId: icpVersions.id, name: icpProfiles.name, version: icpVersions.version, serviceId: icpProfiles.serviceOfferingId, markets: icpVersions.markets, personas: icpVersions.personas }).from(icpProfiles)
      .innerJoin(icpVersions, and(eq(icpVersions.icpProfileId, icpProfiles.id), eq(icpVersions.version, icpProfiles.currentVersion)))
      .where(and(eq(icpProfiles.organizationId, org), eq(icpProfiles.status, "active")));
    const { contentAssets } = await import("@/db/schema");
    const content = await tx.select({ id: contentAssets.id, title: contentAssets.title, serviceId: contentAssets.serviceOfferingId, status: contentAssets.status }).from(contentAssets).where(eq(contentAssets.organizationId, org));
    const [o] = await tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, org));
    return { services, icps, content, markets: o!.settings.allowedMarkets };
  });
}
