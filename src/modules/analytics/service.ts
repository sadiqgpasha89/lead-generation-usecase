import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accountContacts, accounts, agentRuns, campaignExperiments, campaigns, contacts, meetings, opportunities, outreachMessages, replies, scoreSnapshots, serviceOfferings, signals, users,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { toCsv } from "@/lib/csv";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";

export const analyticsQuery = z.object({
  from: z.iso.date().optional(), to: z.iso.date().optional(), service: z.uuid().optional(), campaign: z.uuid().optional(), owner: z.uuid().optional(),
  country: z.string().length(2).optional(), industry: z.string().max(100).optional(),
});
export type AnalyticsQuery = z.infer<typeof analyticsQuery>;

/** One definition per metric, shown in the UI and exported alongside values. */
export const METRICS = {
  discovered: "Accounts first recorded in the period.",
  qualified: "Of those, accounts whose latest score is 60 or higher and not excluded.",
  contacts: "Contacts at those accounts with verified or provider-reported status.",
  delivered: "Messages accepted by the provider or confirmed delivered (includes later replies).",
  positive: "Replies categorised as positive interest, meeting request or information request.",
  meetings: "Meetings recorded (not cancelled).",
  opportunities: "Opportunities created.",
  pipeline: "Sum of human-entered values on open and won opportunities sourced from a campaign. Attribution: source campaign of the originating reply. Not causal.",
} as const;

const DELIVERED = ["sent", "delivered", "replied", "unsubscribed", "complained"];
const POSITIVE = ["positive_interest", "meeting_request", "information_request"];

export async function analytics(ctx: Ctx, q: AnalyticsQuery) {
  authorize(ctx, "analytics:read");
  const from = q.from ? new Date(`${q.from}T00:00:00Z`) : null;
  const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : null;
  const within = (d: Date | null): boolean => d !== null && (!from || d >= from) && (!to || d <= to);
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    // Pilot-scale aggregation in application code; move to SQL rollups before workspaces exceed tens of thousands of rows.
    const campaignRows = await tx.select().from(campaigns).where(eq(campaigns.organizationId, org));
    const selected = campaignRows.filter((c) => (!q.campaign || c.id === q.campaign) && (!q.service || c.serviceOfferingId === q.service) && (!q.owner || c.ownerUserId === q.owner));
    const campaignIds = new Set(selected.map((c) => c.id));
    const campaignScoped = Boolean(q.campaign || q.service || q.owner);
    const accountRows = await tx.select({ a: accounts, score: scoreSnapshots.totalScore, excluded: scoreSnapshots.excluded }).from(accounts)
      .leftJoin(scoreSnapshots, and(eq(scoreSnapshots.accountId, accounts.id), eq(scoreSnapshots.isLatest, true))).where(and(eq(accounts.organizationId, org), isNull(accounts.deletedAt)));
    const accountOk = new Set(accountRows.filter((r) => (!q.country || r.a.countryCode === q.country) && (!q.industry || r.a.industry === q.industry)).map((r) => r.a.id));
    const cohort = accountRows.filter((r) => accountOk.has(r.a.id) && within(r.a.createdAt));
    const qualified = cohort.filter((r) => !r.excluded && (r.score ?? 0) >= 60);
    const cohortIds = new Set(cohort.map((r) => r.a.id));
    const people = await tx.select({ accountId: accountContacts.accountId, id: contacts.id, status: contacts.verificationStatus }).from(accountContacts)
      .innerJoin(contacts, eq(contacts.id, accountContacts.contactId)).where(and(eq(accountContacts.organizationId, org), isNull(contacts.deletedAt)));
    const usableContacts = new Set(people.filter((p) => cohortIds.has(p.accountId) && ["verified", "provider_reported"].includes(p.status)).map((p) => p.id));
    const inScope = (r: { accountId: string | null; campaignId: string | null }) => r.accountId !== null && accountOk.has(r.accountId) && (!campaignScoped || (r.campaignId !== null && campaignIds.has(r.campaignId)));
    const messages = (await tx.select().from(outreachMessages).where(eq(outreachMessages.organizationId, org))).filter((m) => inScope(m) && within(m.sentAt));
    const replyRows = (await tx.select().from(replies).where(eq(replies.organizationId, org))).filter((r) => inScope(r) && within(r.receivedAt));
    const opps = (await tx.select().from(opportunities).where(eq(opportunities.organizationId, org))).filter((o) => inScope({ accountId: o.accountId, campaignId: o.sourceCampaignId }) && within(o.createdAt));
    const oppIds = new Set(opps.map((o) => o.id));
    const meetingRows = (await tx.select().from(meetings).where(eq(meetings.organizationId, org))).filter((m) => accountOk.has(m.accountId) && within(m.createdAt) && m.status !== "cancelled" && (!campaignScoped || (m.opportunityId !== null && oppIds.has(m.opportunityId))));
    const signalRows = (await tx.select().from(signals).where(eq(signals.organizationId, org))).filter((s) => accountOk.has(s.accountId) && within(s.detectedAt));
    const delivered = messages.filter((m) => DELIVERED.includes(m.status));
    const positive = replyRows.filter((r) => POSITIVE.includes(r.category));
    const pipeline: Record<string, number> = {};
    for (const o of opps) if (o.sourceCampaignId && o.stage !== "lost" && o.estimatedValue !== null && o.currency) pipeline[o.currency] = (pipeline[o.currency] ?? 0) + o.estimatedValue;
    const [spend] = await tx.select({ cost: sql<number>`coalesce(sum(estimated_cost),0)::float`, runs: sql<number>`count(*)::int`, failed: sql<number>`count(*) filter (where status = 'failed')::int`, researched: sql<number>`count(*) filter (where workflow_name = 'researchAccount' and status = 'succeeded')::int` }).from(agentRuns)
      .where(and(eq(agentRuns.organizationId, org), from ? sql`created_at >= ${from.toISOString()}` : undefined, to ? sql`created_at <= ${to.toISOString()}` : undefined));
    const group = <T,>(items: T[], key: (t: T) => string | null) => Object.entries(items.reduce<Record<string, number>>((acc, t) => { const k = key(t) ?? "Unknown"; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {})).sort((a, b) => b[1] - a[1]);
    const reviewed = signalRows.filter((s) => ["accepted", "rejected", "dismissed"].includes(s.status));
    const services = await tx.select({ id: serviceOfferings.id, name: serviceOfferings.name }).from(serviceOfferings).where(eq(serviceOfferings.organizationId, org));
    const owners = await tx.select({ id: users.id, name: users.displayName }).from(users);
    const experiments = await tx.select().from(campaignExperiments).where(eq(campaignExperiments.organizationId, org)).limit(25);
    const wonOpps = opps.filter((o) => o.stage === "won").length;
    const sqlOpps = opps.filter((o) => ["sql", "discovery", "proposal", "negotiation", "won"].includes(o.stage)).length;
    const conversion = {
      discoveredToQualified: cohort.length ? qualified.length / cohort.length : null,
      qualifiedToOpportunity: qualified.length ? opps.length / qualified.length : null,
      opportunityToSql: opps.length ? sqlOpps / opps.length : null,
      opportunityToWin: opps.length ? wonOpps / opps.length : null,
    };
    return {
      values: {
        discovered: cohort.length, qualified: qualified.length, contacts: usableContacts.size, delivered: delivered.length, positive: positive.length,
        meetings: meetingRows.length, opportunities: opps.length,
      },
      conversion,
      experiments,
      pipeline: Object.keys(pipeline).length ? pipeline : null,
      activeCampaigns: selected.filter((c) => c.status === "active").length,
      quality: {
        sent: messages.length,
        bounced: messages.filter((m) => m.status === "bounced").length,
        optOuts: messages.filter((m) => m.status === "unsubscribed" || m.status === "complained").length,
        replies: replyRows.length,
        signalAcceptance: reviewed.length ? reviewed.filter((s) => s.status === "accepted").length / reviewed.length : null,
        verifiedShare: people.length ? people.filter((p) => p.status === "verified").length / people.length : null,
      },
      cost: { aiSpendUsd: spend!.cost, runs: spend!.runs, failedRuns: spend!.failed, perResearchedAccount: spend!.cost > 0 && spend!.researched ? spend!.cost / spend!.researched : null },
      byIndustry: group(qualified, (r) => r.a.industry), byCountry: group(cohort, (r) => r.a.countryCode),
      byCampaign: selected.map((c) => ({ name: c.name, delivered: delivered.filter((m) => m.campaignId === c.id).length, positive: positive.filter((r) => r.campaignId === c.id).length, opportunities: opps.filter((o) => o.sourceCampaignId === c.id).length })),
      options: { services, campaigns: campaignRows.map((c) => ({ id: c.id, name: c.name })), owners: owners.filter((o) => campaignRows.some((c) => c.ownerUserId === o.id)), countries: [...new Set(accountRows.map((r) => r.a.countryCode).filter((v): v is string => !!v))].sort(), industries: [...new Set(accountRows.map((r) => r.a.industry).filter((v): v is string => !!v))].sort() },
      generatedAt: new Date(),
    };
  });
}

export async function exportAnalytics(ctx: Ctx, q: AnalyticsQuery): Promise<string> {
  authorize(ctx, "export:create");
  const data = await analytics(ctx, q);
  await withTenant(ctx.organizationId, (tx) => audit(tx, ctx, { action: "export.analytics" }));
  const rows: unknown[][] = Object.entries(data.values).map(([k, v]) => [k, v, METRICS[k as keyof typeof METRICS]]);
  rows.push(["pipeline", data.pipeline ? Object.entries(data.pipeline).map(([c, v]) => `${c} ${v}`).join("; ") : "unavailable", METRICS.pipeline]);
  rows.push(["period", `${q.from ?? "start"} to ${q.to ?? "now"} (UTC)`, "Date range of this export."]);
  return toCsv(["Metric", "Value", "Definition"], rows);
}
