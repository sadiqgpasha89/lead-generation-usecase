import { and, desc, eq, inArray, notInArray } from "drizzle-orm";
import { accounts, campaigns, contacts, opportunities, replies, serviceOfferings, signalEvidence, signals, type SalesBrief } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { salesAgent } from "@/modules/agents/definitions";
import { runAgent } from "@/modules/agents/runtime";
import { audit } from "@/modules/audit/service";

/**
 * Creates the sales handoff for a positive reply. Replay-safe, and attaches to an open opportunity for the
 * same account and service instead of creating a duplicate. Value, budget and timing are never inferred.
 */
export async function createHandoff(organizationId: string, replyId: string, runId: string): Promise<{ opportunityId: string; created: boolean }> {
  const data = await withTenant(organizationId, async (tx) => {
    const [row] = await tx.select({ reply: replies, account: accounts, title: contacts.jobTitle, serviceId: campaigns.serviceOfferingId, serviceName: serviceOfferings.name, campaignId: campaigns.id, owner: accounts.ownerUserId })
      .from(replies).innerJoin(accounts, eq(accounts.id, replies.accountId)).leftJoin(contacts, eq(contacts.id, replies.contactId))
      .innerJoin(campaigns, eq(campaigns.id, replies.campaignId)).innerJoin(serviceOfferings, eq(serviceOfferings.id, campaigns.serviceOfferingId))
      .where(and(eq(replies.organizationId, organizationId), eq(replies.id, replyId)));
    if (!row) throw notFound("Reply");
    const [existing] = await tx.select({ id: opportunities.id }).from(opportunities).where(and(eq(opportunities.organizationId, organizationId), eq(opportunities.accountId, row.account.id), eq(opportunities.serviceOfferingId, row.serviceId), notInArray(opportunities.stage, ["won", "lost"])));
    const accepted = await tx.select({ id: signalEvidence.id, summary: signalEvidence.shortSummary }).from(signals).innerJoin(signalEvidence, eq(signalEvidence.signalId, signals.id))
      .where(and(eq(signals.organizationId, organizationId), eq(signals.accountId, row.account.id), inArray(signals.status, ["accepted"]))).orderBy(desc(signals.detectedAt)).limit(5);
    return { row, existing, evidence: accepted };
  });
  if (data.existing) return { opportunityId: data.existing.id, created: false };
  let brief: SalesBrief | null = null;
  try {
    brief = await runAgent(organizationId, runId, "sales-brief", salesAgent, {
      company: data.row.account.legalName, contactTitle: data.row.title, serviceName: data.row.serviceName,
      replySummary: (data.row.reply.bodyText ?? "").slice(0, 600), evidence: data.evidence,
    });
    brief.evidenceIds = brief.evidenceIds.filter((id) => data.evidence.some((e) => e.id === id));
  } catch (error) {
    log.warn("sales brief unavailable", { organizationId, replyId, errorName: (error as Error).name });
  }
  return withTenant(organizationId, async (tx) => {
    // Serialise on the account so concurrent handoffs cannot both insert.
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, data.row.account.id)).for("update");
    const [open] = await tx.select({ id: opportunities.id }).from(opportunities).where(and(eq(opportunities.organizationId, organizationId), eq(opportunities.accountId, data.row.account.id), eq(opportunities.serviceOfferingId, data.row.serviceId), notInArray(opportunities.stage, ["won", "lost"])));
    if (open) return { opportunityId: open.id, created: false };
    const [created] = await tx.insert(opportunities).values({
      organizationId, accountId: data.row.account.id, primaryContactId: data.row.reply.contactId, serviceOfferingId: data.row.serviceId, sourceCampaignId: data.row.campaignId,
      sourceReplyId: replyId, name: `${data.row.account.legalName}: ${data.row.serviceName}`, stage: "mql", ownerUserId: data.row.owner, brief,
    }).returning({ id: opportunities.id });
    await audit(tx, { organizationId, actorType: "system" }, { action: "sales.handoff_created", objectType: "opportunity", objectId: created!.id });
    return { opportunityId: created!.id, created: true };
  });
}
