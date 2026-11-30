import { and, eq, inArray } from "drizzle-orm";
import { approvals, campaigns, outreachMessages } from "@/db/schema";
import type { Tx } from "@/db/tenant";
import { audit, type Actor } from "@/modules/audit/service";

/** A material change voids approvals, returns the campaign to draft and withdraws unsent messages. */
export async function invalidateCampaign(tx: Tx, actor: Actor, campaignId: string, why: string): Promise<void> {
  const org = actor.organizationId;
  const stale = await tx.update(approvals).set({ status: "stale", decisionReason: why })
    .where(and(eq(approvals.organizationId, org), eq(approvals.objectId, campaignId), inArray(approvals.status, ["pending", "approved"]))).returning({ id: approvals.id });
  await tx.update(outreachMessages).set({ status: "cancelled", failureCode: "APPROVAL_STALE", failureSafeMessage: why })
    .where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.campaignId, campaignId), inArray(outreachMessages.status, ["queued", "deferred"])));
  const changed = await tx.update(campaigns).set({ status: "draft" })
    .where(and(eq(campaigns.organizationId, org), eq(campaigns.id, campaignId), inArray(campaigns.status, ["in_review", "approved", "scheduled", "active", "paused"]))).returning({ id: campaigns.id });
  if (stale.length || changed.length) await audit(tx, actor, { action: "campaign.approval_invalidated", objectType: "campaign", objectId: campaignId, reason: why });
}

export async function invalidateCampaignsUsingContent(tx: Tx, actor: Actor, contentAssetId: string): Promise<void> {
  const rows = await tx.select({ id: campaigns.id, config: campaigns.channelConfig }).from(campaigns).where(eq(campaigns.organizationId, actor.organizationId));
  for (const c of rows) if (c.config.steps.some((s) => s.contentAssetId === contentAssetId)) await invalidateCampaign(tx, actor, c.id, "Campaign content changed.");
}
