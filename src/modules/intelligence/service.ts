import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  abmListAccounts, abmLists, accounts, BUYING_COMMITTEE_ROLES, buyingCommitteeMembers,
  competitorProfiles, inboundForms, marketingEvents, opportunities, scoreSnapshots, seoContentPlans, serviceOfferings,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { conflict, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/* ───── Competitor Intelligence ───── */
export const competitorInput = z.object({
  name: z.string().trim().min(2).max(120),
  domain: z.string().trim().max(200).optional(),
  positioning: z.string().trim().min(5).max(1000),
  strengths: z.array(z.string().trim().min(2).max(200)).max(15).default([]),
  differentiators: z.array(z.string().trim().min(2).max(200)).max(15).default([]),
  sourceUrl: z.url({ protocol: /^https?$/ }).optional(),
});

export async function createCompetitor(ctx: Ctx, raw: z.input<typeof competitorInput>) {
  authorize(ctx, "account:write");
  const input = competitorInput.parse(raw);
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(competitorProfiles).values({
      ...input, organizationId: ctx.organizationId, lastVerifiedAt: new Date(), createdBy: ctx.userId,
    }).onConflictDoNothing().returning();
    if (!row) throw conflict("A competitor profile with this name already exists.");
    await audit(tx, ctx, { action: "competitor.created", objectType: "competitor_profile", objectId: row.id });
    return row;
  });
}

export async function listCompetitors(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select().from(competitorProfiles).where(eq(competitorProfiles.organizationId, ctx.organizationId)).orderBy(desc(competitorProfiles.lastVerifiedAt)).limit(50));
}

/* ───── Account-Based Marketing (ABM) ───── */
export const abmListInput = z.object({
  name: z.string().trim().min(2).max(120),
  tier: z.enum(["tier_1", "tier_2", "tier_3"]).default("tier_1"),
  serviceOfferingId: z.uuid().optional(),
  objective: z.string().trim().max(500).optional(),
});

export async function createAbmList(ctx: Ctx, raw: z.input<typeof abmListInput>) {
  authorize(ctx, "campaign:write");
  const input = abmListInput.parse(raw);
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(abmLists).values({ ...input, organizationId: ctx.organizationId, createdBy: ctx.userId }).onConflictDoNothing().returning();
    if (!row) throw conflict("An ABM list with this name already exists.");
    await audit(tx, ctx, { action: "abm.list_created", objectType: "abm_list", objectId: row.id });
    return row;
  });
}

export async function addAccountToAbmList(ctx: Ctx, listId: string, accountId: string, notes?: string): Promise<void> {
  authorize(ctx, "campaign:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [list] = await tx.select({ id: abmLists.id }).from(abmLists).where(and(eq(abmLists.organizationId, ctx.organizationId), eq(abmLists.id, listId)));
    if (!list) throw notFound("ABM list");
    const [acc] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!acc) throw notFound("Account");
    await tx.insert(abmListAccounts).values({ organizationId: ctx.organizationId, abmListId: listId, accountId, notes }).onConflictDoNothing();
    await audit(tx, ctx, { action: "abm.account_added", objectType: "abm_list", objectId: listId, details: { accountId } });
  });
}

export async function listAbmOverview(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const lists = await tx.select({ list: abmLists, serviceName: serviceOfferings.name }).from(abmLists)
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, abmLists.serviceOfferingId))
      .where(eq(abmLists.organizationId, ctx.organizationId)).orderBy(desc(abmLists.createdAt));

    const memberships = await tx.select({
      abmListId: abmListAccounts.abmListId,
      accountId: accounts.id,
      legalName: accounts.legalName,
      industry: accounts.industry,
      score: scoreSnapshots.totalScore,
      notes: abmListAccounts.notes,
    }).from(abmListAccounts)
      .innerJoin(accounts, eq(accounts.id, abmListAccounts.accountId))
      .leftJoin(scoreSnapshots, and(eq(scoreSnapshots.accountId, accounts.id), eq(scoreSnapshots.isLatest, true)))
      .where(and(eq(abmListAccounts.organizationId, ctx.organizationId), isNull(accounts.deletedAt)));

    const accIds = [...new Set(memberships.map((m) => m.accountId))];
    const committeeRows = accIds.length
      ? await tx.select({ accountId: buyingCommitteeMembers.accountId, role: buyingCommitteeMembers.role, contactId: buyingCommitteeMembers.contactId, status: buyingCommitteeMembers.status })
          .from(buyingCommitteeMembers).where(and(eq(buyingCommitteeMembers.organizationId, ctx.organizationId), inArray(buyingCommitteeMembers.accountId, accIds)))
      : [];

    return lists.map(({ list, serviceName }) => {
      const items = memberships.filter((m) => m.abmListId === list.id).map((m) => {
        const covered = new Set(committeeRows.filter((c) => c.accountId === m.accountId && c.contactId && c.status !== "gap").map((c) => c.role));
        return {
          ...m,
          committeeCoveragePercent: Math.round((covered.size / BUYING_COMMITTEE_ROLES.length) * 100),
        };
      });
      return { list, serviceName, accounts: items };
    });
  });
}

/* ───── Webinars & Events ───── */
export const eventInput = z.object({
  title: z.string().trim().min(3).max(150),
  eventType: z.enum(["webinar", "executive_briefing", "roundtable"]).default("webinar"),
  startsAt: z.iso.datetime({ offset: true }),
  serviceOfferingId: z.uuid().optional(),
  marketCode: z.string().trim().toUpperCase().length(2).default("IN"),
  createRegistrationForm: z.boolean().default(true),
});

export async function createMarketingEvent(ctx: Ctx, raw: z.input<typeof eventInput>) {
  authorize(ctx, "campaign:write");
  const input = eventInput.parse(raw);
  return withTenant(ctx.organizationId, async (tx) => {
    let registrationFormId: string | null = null;
    if (input.createRegistrationForm) {
      const slug = `event-${input.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 35)}-${Date.now().toString(36).slice(-4)}`;
      const [form] = await tx.insert(inboundForms).values({
        organizationId: ctx.organizationId,
        slug,
        name: `${input.title} Registration`,
        formType: "webinar",
        serviceOfferingId: input.serviceOfferingId ?? null,
        marketCode: input.marketCode,
        questions: [{ key: "role", label: "Job Title / Role", required: true }],
        createdBy: ctx.userId,
      }).returning({ id: inboundForms.id });
      registrationFormId = form!.id;
    }
    const [row] = await tx.insert(marketingEvents).values({
      organizationId: ctx.organizationId,
      title: input.title,
      eventType: input.eventType,
      startsAt: new Date(input.startsAt),
      serviceOfferingId: input.serviceOfferingId ?? null,
      marketCode: input.marketCode,
      status: "open",
      registrationFormId,
      createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, { action: "event.created", objectType: "marketing_event", objectId: row!.id });
    return row!;
  });
}

export async function listMarketingEvents(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ event: marketingEvents, formSlug: inboundForms.slug, serviceName: serviceOfferings.name }).from(marketingEvents)
      .leftJoin(inboundForms, eq(inboundForms.id, marketingEvents.registrationFormId))
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, marketingEvents.serviceOfferingId))
      .where(eq(marketingEvents.organizationId, ctx.organizationId)).orderBy(desc(marketingEvents.startsAt)).limit(50));
}

/* ───── SEO & Editorial Content Planning ───── */
export const seoPlanInput = z.object({
  topic: z.string().trim().min(3).max(200),
  targetKeyword: z.string().trim().min(2).max(120),
  serviceOfferingId: z.uuid().optional(),
  funnelStage: z.enum(["awareness", "consideration", "decision"]).default("awareness"),
  targetMonth: z.string().trim().regex(/^\d{4}-\d{2}$/, "Use YYYY-MM format"),
});

export async function createSeoPlan(ctx: Ctx, raw: z.input<typeof seoPlanInput>) {
  authorize(ctx, "content:write");
  const input = seoPlanInput.parse(raw);
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(seoContentPlans).values({ ...input, organizationId: ctx.organizationId, createdBy: ctx.userId }).returning();
    await audit(tx, ctx, { action: "seo.plan_created", objectType: "seo_content_plan", objectId: row!.id });
    return row!;
  });
}

export async function listSeoPlans(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ plan: seoContentPlans, serviceName: serviceOfferings.name }).from(seoContentPlans)
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, seoContentPlans.serviceOfferingId))
      .where(eq(seoContentPlans.organizationId, ctx.organizationId)).orderBy(desc(seoContentPlans.targetMonth)).limit(100));
}

/* ───── Weighted Pipeline Forecast (Model-Derived with Explicit Disclosures) ───── */
const STAGE_WEIGHTS: Record<string, number> = {
  new: 0.05, mql: 0.1, sales_accepted: 0.2, sql: 0.35, discovery: 0.45, proposal: 0.65, negotiation: 0.85, won: 1, lost: 0, nurture: 0.05,
};

export async function computePipelineForecast(ctx: Ctx) {
  authorize(ctx, "analytics:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const opps = await tx.select().from(opportunities).where(eq(opportunities.organizationId, ctx.organizationId));
    const openOpps = opps.filter((o) => !["won", "lost"].includes(o.stage));
    const valuedOpen = openOpps.filter((o) => o.estimatedValue !== null && o.currency);

    const byCurrency: Record<string, { unweightedOpen: number; weightedForecast: number; count: number }> = {};
    for (const o of valuedOpen) {
      const c = o.currency!;
      const cur = byCurrency[c] ?? { unweightedOpen: 0, weightedForecast: 0, count: 0 };
      const prob = o.probability !== null ? o.probability / 100 : (STAGE_WEIGHTS[o.stage] ?? 0.1);
      cur.unweightedOpen += o.estimatedValue!;
      cur.weightedForecast += Math.round(o.estimatedValue! * prob);
      cur.count++;
      byCurrency[c] = cur;
    }

    return {
      openOpportunitiesCount: openOpps.length,
      valuedOpportunitiesCount: valuedOpen.length,
      coverage: openOpps.length ? valuedOpen.length / openOpps.length : null,
      byCurrency: Object.keys(byCurrency).length ? byCurrency : null,
      isModelDerived: true,
      disclosure: valuedOpen.length
        ? "Weighted forecast applies stage probability weights to human-entered opportunity values. Do not treat as committed revenue."
        : "Forecast unavailable: no human-entered monetary values exist on open opportunities.",
    };
  });
}
