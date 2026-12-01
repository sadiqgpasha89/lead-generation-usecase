import { beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/tenant";
import { accounts, opportunities, serviceOfferings } from "@/db/schema";
import { addAccountToAbmList, computePipelineForecast, createAbmList, createCompetitor, createMarketingEvent, createSeoPlan, listAbmOverview, listCompetitors, listMarketingEvents, listSeoPlans } from "@/modules/intelligence/service";
import { setValue } from "@/modules/sales/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("phase 6 advanced growth intelligence", () => {
  it("tracks competitor profiles, webinars with registration forms, and SEO content plans per tenant", async () => {
    const marketer = await org.as("marketer");
    const outsider = await otherOrganization();
    const [svc] = await withTenant(org.organizationId, (tx) => tx.select().from(serviceOfferings).limit(1));

    const comp = await createCompetitor(marketer, {
      name: `Rival Analytics ${Date.now()}`,
      domain: "rivalanalytics.example",
      positioning: "Regional BI consultancy focused on legacy reporting migrations.",
      differentiators: ["KAN offers integrated governance and cloud data engineering."],
      sourceUrl: "https://rivalanalytics.example/about",
    });
    expect((await listCompetitors(marketer)).some((c) => c.id === comp.id)).toBe(true);
    expect((await listCompetitors(outsider)).some((c) => c.id === comp.id)).toBe(false);

    const evt = await createMarketingEvent(marketer, {
      title: "UAE Cloud Data Modernization Briefing",
      eventType: "webinar",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      serviceOfferingId: svc!.id,
      marketCode: "AE",
      createRegistrationForm: true,
    });
    expect(evt.registrationFormId).toBeTruthy();
    expect((await listMarketingEvents(marketer)).some((e) => e.event.id === evt.id && Boolean(e.formSlug))).toBe(true);

    const seo = await createSeoPlan(marketer, {
      topic: "Enterprise Lakehouse Governance in India",
      targetKeyword: "cloud data governance india",
      serviceOfferingId: svc!.id,
      funnelStage: "consideration",
      targetMonth: "2027-02",
    });
    expect((await listSeoPlans(marketer)).some((p) => p.plan.id === seo.id)).toBe(true);
  });

  it("manages ABM target lists with buying committee coverage and computes honest weighted pipeline forecasts", async () => {
    const marketer = await org.as("marketer");
    const sales = await org.as("sales_manager");
    const outsider = await otherOrganization();
    const [acc] = await withTenant(org.organizationId, (tx) => tx.select().from(accounts).limit(1));
    const [svc] = await withTenant(org.organizationId, (tx) => tx.select().from(serviceOfferings).limit(1));

    const list = await createAbmList(marketer, { name: `Tier 1 Logistics ${Date.now()}`, tier: "tier_1", serviceOfferingId: svc!.id });
    await expectCode(addAccountToAbmList(outsider, list.id, acc!.id), "NOT_FOUND");
    await addAccountToAbmList(marketer, list.id, acc!.id, "Target Q1 outreach");

    const overview = await listAbmOverview(marketer);
    const entry = overview.find((l) => l.list.id === list.id);
    expect(entry?.accounts).toHaveLength(1);
    expect(entry?.accounts[0]?.committeeCoveragePercent).toBeGreaterThanOrEqual(0);

    const [opp] = await withTenant(org.organizationId, (tx) => tx.select().from(opportunities).limit(1));
    if (opp) {
      await setValue(sales, opp.id, { estimatedValue: 500_000, currency: "INR" });
      const forecast = await computePipelineForecast(sales);
      expect(forecast.isModelDerived).toBe(true);
      expect(forecast.byCurrency?.INR?.unweightedOpen).toBeGreaterThanOrEqual(500_000);
      expect(forecast.byCurrency?.INR?.weightedForecast).toBeGreaterThan(0);
    }
  });
});
