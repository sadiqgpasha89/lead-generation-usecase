import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { accounts, campaigns, contacts, meetings, opportunities, outreachMessages, replies, serviceOfferings, signalEvidence, stageEnum, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { conflict, invalid, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { scoreAccount } from "@/modules/scoring/service";

export type Stage = (typeof stageEnum.enumValues)[number];
export const TRANSITIONS: Record<Stage, Stage[]> = {
  new: ["mql", "lost"], mql: ["sales_accepted", "nurture", "lost"], sales_accepted: ["sql", "nurture", "lost"], sql: ["discovery", "nurture", "lost"],
  discovery: ["proposal", "nurture", "lost"], proposal: ["negotiation", "won", "lost"], negotiation: ["won", "lost"], won: [], lost: [], nurture: ["mql", "lost"],
};

const columns = {
  opportunity: opportunities, accountName: accounts.legalName, contactName: contacts.fullName, serviceName: serviceOfferings.name, campaignName: campaigns.name, owner: users.displayName,
};

export async function listOpportunities(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select(columns).from(opportunities).innerJoin(accounts, eq(accounts.id, opportunities.accountId))
      .leftJoin(contacts, eq(contacts.id, opportunities.primaryContactId)).leftJoin(serviceOfferings, eq(serviceOfferings.id, opportunities.serviceOfferingId))
      .leftJoin(campaigns, eq(campaigns.id, opportunities.sourceCampaignId)).leftJoin(users, eq(users.id, opportunities.ownerUserId))
      .where(eq(opportunities.organizationId, ctx.organizationId)).orderBy(desc(opportunities.updatedAt)).limit(200));
}

export async function getOpportunity(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [row] = await tx.select(columns).from(opportunities).innerJoin(accounts, eq(accounts.id, opportunities.accountId))
      .leftJoin(contacts, eq(contacts.id, opportunities.primaryContactId)).leftJoin(serviceOfferings, eq(serviceOfferings.id, opportunities.serviceOfferingId))
      .leftJoin(campaigns, eq(campaigns.id, opportunities.sourceCampaignId)).leftJoin(users, eq(users.id, opportunities.ownerUserId))
      .where(and(eq(opportunities.organizationId, org), eq(opportunities.id, id)));
    if (!row) throw notFound("Opportunity");
    const contactId = row.opportunity.primaryContactId;
    const history = contactId ? await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.contactId, contactId))).orderBy(asc(outreachMessages.scheduledAt)) : [];
    const replyRows = can(ctx.role, "contact:read_pii") ? await tx.select().from(replies).where(and(eq(replies.organizationId, org), eq(replies.accountId, row.opportunity.accountId))).orderBy(desc(replies.receivedAt)) : [];
    const meetingRows = await tx.select().from(meetings).where(and(eq(meetings.organizationId, org), eq(meetings.opportunityId, id))).orderBy(asc(meetings.startsAt));
    const ids = row.opportunity.brief?.evidenceIds ?? [];
    const evidence = (await tx.select().from(signalEvidence).where(eq(signalEvidence.organizationId, org))).filter((e) => ids.includes(e.id));
    return { ...row, history, replies: replyRows, meetings: meetingRows, evidence };
  });
}

export const stageInput = z.object({ stage: z.enum(stageEnum.enumValues), reason: z.string().trim().min(3, "Give a reason").max(500) });

export async function changeStage(ctx: Ctx, id: string, input: z.infer<typeof stageInput>): Promise<void> {
  authorize(ctx, "sales:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [o] = await tx.select().from(opportunities).where(and(eq(opportunities.organizationId, ctx.organizationId), eq(opportunities.id, id))).for("update");
    if (!o) throw notFound("Opportunity");
    if (!TRANSITIONS[o.stage].includes(input.stage)) throw conflict(`Cannot move from ${o.stage.replace("_", " ")} to ${input.stage.replace("_", " ")}.`);
    await tx.update(opportunities).set({
      stage: input.stage, ownerUserId: o.ownerUserId ?? ctx.userId, acceptedAt: input.stage === "sales_accepted" ? new Date() : o.acceptedAt,
      closedAt: input.stage === "won" || input.stage === "lost" ? new Date() : null, lossReason: input.stage === "lost" ? input.reason : o.lossReason,
    }).where(eq(opportunities.id, id));
    await audit(tx, ctx, { action: "sales.stage_changed", objectType: "opportunity", objectId: id, reason: input.reason, details: { from: o.stage, to: input.stage } });
  });
}

export const valueInput = z.object({ estimatedValue: z.coerce.number().positive().max(1_000_000_000), currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/) });

export async function setValue(ctx: Ctx, id: string, input: z.infer<typeof valueInput>): Promise<void> {
  authorize(ctx, "sales:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(opportunities).set(input).where(and(eq(opportunities.organizationId, ctx.organizationId), eq(opportunities.id, id))).returning({ id: opportunities.id });
    if (!rows.length) throw notFound("Opportunity");
    await audit(tx, ctx, { action: "sales.value_set", objectType: "opportunity", objectId: id, details: input });
  });
}

export const meetingInput = z.object({
  opportunityId: z.uuid(), title: z.string().trim().min(3).max(200), startsAt: z.iso.datetime({ offset: true }), durationMinutes: z.coerce.number().int().min(15).max(240).default(30),
  timezone: z.string().refine((tz) => Intl.supportedValuesOf("timeZone").includes(tz) || tz === "Asia/Kolkata", "Unknown time zone"),
});

/** Records a meeting in the workspace. No calendar invitation is sent. */
export async function createMeeting(ctx: Ctx, input: z.infer<typeof meetingInput>): Promise<{ id: string }> {
  authorize(ctx, "sales:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [o] = await tx.select().from(opportunities).where(and(eq(opportunities.organizationId, ctx.organizationId), eq(opportunities.id, input.opportunityId)));
    if (!o) throw notFound("Opportunity");
    const startsAt = new Date(input.startsAt);
    if (startsAt.getTime() < Date.now() - 86_400_000) throw invalid("Meeting time is in the past.");
    const [row] = await tx.insert(meetings).values({
      organizationId: ctx.organizationId, opportunityId: o.id, accountId: o.accountId, contactId: o.primaryContactId, title: input.title,
      startsAt, endsAt: new Date(startsAt.getTime() + input.durationMinutes * 60_000), timezone: input.timezone, ownerUserId: ctx.userId,
    }).returning({ id: meetings.id });
    await scoreAccount(tx, ctx.organizationId, o.accountId);
    await audit(tx, ctx, { action: "sales.meeting_created", objectType: "meeting", objectId: row!.id });
    return row!;
  });
}

export async function listMeetings(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ meeting: meetings, accountName: accounts.legalName, contactName: contacts.fullName, owner: users.displayName }).from(meetings)
      .innerJoin(accounts, eq(accounts.id, meetings.accountId)).leftJoin(contacts, eq(contacts.id, meetings.contactId)).leftJoin(users, eq(users.id, meetings.ownerUserId))
      .where(eq(meetings.organizationId, ctx.organizationId)).orderBy(asc(meetings.startsAt)).limit(200));
}
