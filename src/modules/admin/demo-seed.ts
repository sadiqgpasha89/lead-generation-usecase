import { and, asc, eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { accounts, contacts, memberships, organizations, outreachMessages, signals, type OrgSettings } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { env } from "@/lib/env";
import { createAccount, setAccountStatus } from "@/modules/accounts/service";
import { provisionUser } from "@/modules/auth/accounts";
import { activateCampaign, decideApproval, saveCampaign, submitCampaign } from "@/modules/campaigns/service";
import { approveKnowledge, approveService, createKnowledge, saveService } from "@/modules/catalogue/service";
import { recordEligibility } from "@/modules/contacts/service";
import { approveContent, listContent } from "@/modules/content/service";
import type { Ctx, Role } from "@/modules/governance/permissions";
import { activateIcp, saveIcp } from "@/modules/icp/service";
import { processCampaign } from "@/modules/outreach/service";
import { simulateProviderEvent } from "@/modules/outreach/simulator";
import { changeStage, createMeeting, listOpportunities } from "@/modules/sales/service";
import { rescoreAll } from "@/modules/scoring/service";
import { reviewSignal } from "@/modules/signals/service";
import { requestClassification, requestContent, requestDiscovery, requestResearch } from "@/workflows/jobs";

export const DEMO_SLUG = "kan-demo";
const PEOPLE: [Role, string][] = [
  ["owner", "Demo Owner"], ["marketing_manager", "Demo Marketing Manager"], ["marketer", "Demo Marketer"], ["sales_manager", "Demo Sales Manager"],
  ["sales_rep", "Demo Sales Rep"], ["analyst", "Demo Analyst"], ["auditor", "Demo Auditor"],
];
export const demoEmail = (role: Role): string => `${role.replaceAll("_", ".")}@demo.example`;

const SETTINGS: OrgSettings = {
  demo: true, outboundPaused: false, allowSelfApproval: false, dailySendCap: 100, contactFrequencyCapPerWeek: 7, allowedMarkets: ["IN", "AE"],
  senderName: "Demo Outreach Team", senderEmail: "outreach@demo.example", senderVerified: true,
  postalFooter: "DEMO MESSAGE. Fictional sender, for demonstration only. No mail leaves this system.", replyRetentionDays: 180, secondsPerSequenceDay: 60,
};

const SERVICES = [
  { code: "data-analytics", name: "Data & Analytics", approve: true, personas: ["Chief Data Officer", "Head of Data", "Head of BI", "Analytics Director", "Chief Information Officer"],
    claims: ["We can help assess current reporting and analytics needs.", "We offer support for dashboard and report modernisation.", "We offer data integration and analytics engineering services."] },
  { code: "cloud-analytics", name: "Cloud Analytics", approve: true, personas: ["Chief Technology Officer", "Head of Cloud", "Data Platform Lead", "Chief Information Officer"],
    claims: ["We can help plan the move of analytics workloads to a cloud platform.", "We offer cloud data platform design support."] },
  { code: "staff-augmentation", name: "Staff Augmentation", approve: true, personas: ["Chief Technology Officer", "Head of Data", "Engineering Director"],
    claims: ["We can discuss specialist capacity for data and engineering teams.", "We offer contract staffing support, subject to confirmed availability."] },
  { code: "application-services", name: "Application Services", approve: false, personas: ["Chief Information Officer", "Head of Engineering"], claims: ["We offer application modernisation and support services."] },
  { code: "hr-tech", name: "HR Tech Solution", approve: false, personas: ["CHRO", "HR Director"], claims: ["We offer support for HR process digitisation."] },
  { code: "business-solutions", name: "Business Solutions", approve: false, personas: ["Chief Information Officer", "COO"], claims: ["We offer workflow digitisation and integration services."] },
];

const ICPS = [
  { name: "Analytics modernisation (IN, AE)", service: "data-analytics", markets: ["IN", "AE"], industries: ["Financial Services", "Insurance", "Logistics", "Manufacturing", "Pharmaceuticals", "Retail"], technologyIndicators: ["Power BI", "Tableau", "Snowflake", "SQL Server"], signalCategories: ["technology_modernization", "procurement_rfp", "hiring", "leadership_change"] },
  { name: "Cloud analytics migration (IN, AE)", service: "cloud-analytics", markets: ["IN", "AE"], industries: ["Logistics", "Manufacturing", "Technology", "Healthcare", "Retail"], technologyIndicators: ["Azure", "AWS", "Databricks"], signalCategories: ["cloud_migration", "technology_modernization", "funding"] },
  { name: "Specialist capacity (IN, AE)", service: "staff-augmentation", markets: ["IN", "AE"], industries: ["Pharmaceuticals", "Technology", "Professional Services", "Manufacturing"], technologyIndicators: ["AWS", "SAP", "Kubernetes"], signalCategories: ["hiring", "expansion", "funding"] },
];

export async function seedDemo(password: string): Promise<{ created: boolean; organizationId: string; emails: string[] }> {
  if (!env().DEMO_MODE) throw new Error("Demo seeding requires DEMO_MODE=true.");
  const db = systemDb();
  const emails = PEOPLE.map(([role]) => demoEmail(role));
  const [existing] = await db.select().from(organizations).where(eq(organizations.slug, DEMO_SLUG));
  if (existing) return { created: false, organizationId: existing.id, emails };
  const [org] = await db.insert(organizations).values({ name: "KAN Infocom (Demo)", slug: DEMO_SLUG, settings: SETTINGS }).returning({ id: organizations.id });
  const organizationId = org!.id;
  const ctx = {} as Record<Role, Ctx>;
  for (const [role, name] of PEOPLE) {
    const { userId } = await provisionUser({ email: demoEmail(role), name, password });
    await db.insert(memberships).values({ organizationId, userId, role });
    ctx[role] = { organizationId, userId, role, requestId: "seed" };
  }
  const { owner, marketing_manager: manager, marketer, sales_manager: sales } = ctx;

  const serviceIds = new Map<string, string>();
  for (const s of SERVICES) {
    const { id } = await saveService(manager, { code: s.code, name: s.name, description: `DEMO draft description of ${s.name}. Requires validation by the KAN service owner before any real use.`, valuePropositions: [], industries: [], personas: s.personas, geographies: ["IN", "AE"], restrictions: ["No customer names, certifications, metrics or pricing without owner approval."], claims: s.claims, prohibitedClaims: ["guaranteed results", "certified partner"] });
    if (s.approve) await approveService(manager, id);
    serviceIds.set(s.code, id);
  }
  for (const k of [
    { title: "Demo brand voice", assetType: "brand_voice" as const, body: "Plain, specific and courteous. No urgency, superlatives or unverified claims." },
    { title: "Demo outreach policy", assetType: "policy" as const, body: "B2B email only, to reviewed contacts in enabled markets. Every message identifies the sender and offers unsubscribe." },
  ]) await approveKnowledge(manager, (await createKnowledge(manager, k)).id);

  const icps = new Map<string, { profileId: string }>();
  for (const i of ICPS) {
    const { service, ...fields } = i;
    const spec = SERVICES.find((s) => s.code === service)!;
    const { id } = await saveIcp(manager, { ...fields, serviceOfferingId: serviceIds.get(service)!, employeeBands: ["501-1000", "1001-5000", "5001-10000", "10001+"], personas: spec.personas, exclusions: [], scoringWeights: { serviceFit: 25, industryFit: 15, buyingSignals: 25, personaFit: 15, dataConfidence: 10, engagement: 10 } });
    await activateIcp(manager, id);
    icps.set(service, { profileId: id });
    await requestDiscovery(marketer, id);
  }

  const all = await withTenant(organizationId, (tx) => tx.select().from(accounts).where(eq(accounts.organizationId, organizationId)).orderBy(asc(accounts.legalName)));
  for (const a of all) await requestResearch(marketer, a.id);

  // Reviewed signals: most accepted, a few left for the presenter to review live.
  const pending = await withTenant(organizationId, (tx) => tx.select({ id: signals.id, account: accounts.legalName }).from(signals).innerJoin(accounts, eq(accounts.id, signals.accountId)).where(and(eq(signals.organizationId, organizationId), eq(signals.status, "pending_review"))).orderBy(asc(accounts.legalName)));
  for (const [n, s] of pending.entries()) if (n % 4 !== 1) await reviewSignal(marketer, s.id, { decision: "accepted", reason: "Demo review: source matches the summary." });

  const competitor = all.find((a) => a.legalName.startsWith("Mirage Peak"));
  if (competitor) await setAccountStatus(manager, competitor.id, "competitor", "Demo: flagged as a competitor to show exclusion.");
  await createAccount(marketer, { legalName: "Quartz Meadow Traders", domain: "quartzmeadow.example", countryCode: "IN", industry: "Retail", technologies: [] });

  // Lawful-basis records are reviewed decisions; here they are demo fixtures. Some contacts are deliberately left without one.
  const people = await withTenant(organizationId, (tx) => tx.select().from(contacts).where(eq(contacts.organizationId, organizationId)).orderBy(asc(contacts.businessEmail)));
  for (const [n, c] of people.entries()) {
    if (n % 7 === 3 || !c.countryCode || !["IN", "AE"].includes(c.countryCode)) continue;
    await recordEligibility(manager, c.id, { marketCode: c.countryCode, basisType: "legitimate_interest_reviewed", sourceReference: "DEMO fixture, not a legal assessment" });
  }
  await rescoreAll(manager);

  const draft = async (code: string, title: string, step: number) => {
    await requestContent(marketer, { serviceOfferingId: serviceIds.get(code)!, title, persona: "Data and technology leader", tone: "consultative", cta: "Would a 20 minute conversation be useful?", step });
    const asset = (await listContent(marketer)).find((c) => c.asset.title === title)!;
    await approveContent(manager, asset.asset.id, asset.revision.qaResult.verdict === "revise" ? "Demo: reviewed flags." : undefined);
    return asset.asset.id;
  };
  const { getIcp } = await import("@/modules/icp/service");
  const campaign = async (name: string, code: string, minScore: number, assets: string[]) => {
    const { current } = await getIcp(manager, icps.get(code)!.profileId);
    return (await saveCampaign(marketer, { name, serviceOfferingId: serviceIds.get(code)!, icpVersionId: current.id, objective: "Start relevant conversations with accounts showing reviewed signals.", markets: ["IN", "AE"], minScore, personas: [], dailyCap: 50, sendWindowStartHour: 0, sendWindowEndHour: 24, businessDaysOnly: false, steps: assets.map((contentAssetId, i) => ({ contentAssetId, delayDays: i ? 3 : 0 })) })).id;
  };

  const live = await campaign("Analytics modernisation: first outreach (demo)", "data-analytics", 60, [await draft("data-analytics", "Analytics introduction", 1), await draft("data-analytics", "Analytics follow-up", 2)]);
  const first = await submitCampaign(marketer, live);
  await decideApproval(manager, first.approvalId, { decision: "approved", reason: "Demo approval of audience and content." });
  await activateCampaign(manager, live);
  await processCampaign(organizationId, live);

  const sent = await withTenant(organizationId, (tx) => tx.select({ m: outreachMessages }).from(outreachMessages).innerJoin(contacts, eq(contacts.id, outreachMessages.contactId)).where(and(eq(outreachMessages.campaignId, live), eq(outreachMessages.status, "sent"))).orderBy(asc(contacts.businessEmail)));
  const script: ({ type: "delivered" } | { type: "unsubscribed" } | { type: "reply"; text: string })[] = [
    { type: "reply", text: "Thanks for reaching out. We are interested. Can we schedule a call next week?" },
    { type: "reply", text: "Please send more details about the dashboard modernisation support." },
    { type: "reply", text: "Please unsubscribe me from these emails." },
    { type: "reply", text: "Not now, maybe next quarter once budget is clearer." },
  ];
  for (const [n, { m }] of sent.entries()) {
    await simulateProviderEvent(manager, { messageId: m.id, type: "delivered" });
    const event = script[n];
    if (event?.type === "reply") {
      const result = await simulateProviderEvent(manager, { messageId: m.id, type: "reply", text: event.text });
      if (result.replyId) await requestClassification(organizationId, result.replyId);
    }
  }
  const [opportunity] = await listOpportunities(sales);
  if (opportunity) {
    await changeStage(sales, opportunity.opportunity.id, { stage: "sales_accepted", reason: "Demo: clear request for a call." });
    await createMeeting(sales, { opportunityId: opportunity.opportunity.id, title: "Introductory discussion (demo)", startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), durationMinutes: 30, timezone: "Asia/Kolkata" });
  }

  // Left pending so an approval can be demonstrated live.
  const waiting = await campaign("Cloud analytics readiness (demo, awaiting approval)", "cloud-analytics", 45, [await draft("cloud-analytics", "Cloud analytics introduction", 1)]);
  await submitCampaign(marketer, waiting);
  await rescoreAll(owner);
  return { created: true, organizationId, emails };
}
