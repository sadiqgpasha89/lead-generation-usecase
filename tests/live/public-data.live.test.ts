import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { database, systemDb } from "@/db/client";
import { accounts, accountSources, contacts, signals as buyingSignals } from "@/db/schema";
import { approveService, saveService } from "@/modules/catalogue/service";
import { createDiscoveryRun, discoveryCriteriaSchema, importDiscoveryRunSelection, performDiscoveryRun, getDiscoveryRun } from "@/modules/discovery/service";
import { activateIcp, saveIcp } from "@/modules/icp/service";
import { gdeltHeadlines, wikidataProfile, wikidataSearch } from "@/modules/integrations/public-data";
import { requestResearch } from "@/workflows/jobs";
import { otherOrganization } from "../helpers";

/* Hits the real Wikidata and GDELT services. Network required; results change over time, so assertions are structural. */
beforeAll(async () => { await database().migrate(); });

describe("live public data", () => {
  it("finds real Indian logistics companies on Wikidata with a website, source and date", async () => {
    const found = await wikidataSearch({ markets: ["IN"], industries: ["Logistics"] }, 8);
    expect(found.length).toBeGreaterThan(0);
    for (const c of found) {
      expect(c.ref).toMatch(/^wikidata:Q\d+$/);
      expect(c.domain).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
      expect(c.domain.endsWith(".example")).toBe(false);
      expect(c.countryCode).toBe("IN");
    }
  });

  it("confirms a known company by its website and rejects a mismatched domain", async () => {
    const evidence = await wikidataProfile("infosys.com", "Infosys");
    expect(evidence[0]).toMatchObject({ kind: "profile", sourceName: "Wikidata" });
    expect(evidence[0]!.sourceUrl).toMatch(/^https:\/\/www\.wikidata\.org\/wiki\/Q\d+$/);
    expect(await wikidataProfile("not-infosys.example.org", "Infosys")).toEqual([]);
  });

  it("returns headlines that name the company, with URL and date", async (ctx) => {
    // GDELT is a free best-effort service and is sometimes unreachable; that is an outage, not a failure of this code.
    const items = await gdeltHeadlines("infosys.com", "Infosys").catch((e: unknown) => {
      if (/unavailable|fetch failed|non-JSON/i.test(String(e))) ctx.skip();
      throw e;
    });
    for (const i of items) {
      expect(i.sourceUrl).toMatch(/^https?:\/\//);
      expect(i.summary.toLowerCase()).toContain("infosys");
      expect(i.publishedDaysAgo).toBeLessThanOrEqual(120);
    }
  });

  it("runs the whole path for a real workspace: discover, import, research, evidence, pending signals, no contacts invented", async () => {
    const owner = await otherOrganization();
    const svc = await saveService(owner, { code: "data-analytics", name: "Data & Analytics", description: "Test service.", valuePropositions: [], industries: [], personas: [], geographies: [], restrictions: [], claims: ["We offer analytics support."], prohibitedClaims: [] });
    await approveService(owner, svc.id);
    const icp = await saveIcp(owner, { name: "Live ICP", serviceOfferingId: svc.id, markets: ["IN"], industries: ["Logistics"], employeeBands: [], personas: ["Head of Data"], technologyIndicators: [], signalCategories: ["technology_modernization", "hiring"], exclusions: [], scoringWeights: { serviceFit: 25, industryFit: 15, buyingSignals: 25, personaFit: 15, dataConfidence: 10, engagement: 10 } });
    await activateIcp(owner, icp.id);

    const run = await createDiscoveryRun(owner, { criteria: discoveryCriteriaSchema.parse({ markets: ["IN"], industries: ["Logistics"], limit: 5 }), autoImport: false });
    await performDiscoveryRun(owner.organizationId, run.id, false, owner.userId);
    const done = await getDiscoveryRun(owner, run.id);
    expect(["completed", "partial"]).toContain(done.status);
    expect(done.results.length).toBeGreaterThan(0);
    expect(done.results.every((r) => r.provider === "wikidata" && r.sourceUrl.startsWith("https://"))).toBe(true);

    const imported = await importDiscoveryRunSelection(owner, run.id, done.results.slice(0, 2).map((r) => r.ref));
    expect(imported.inserted).toBeGreaterThan(0);
    const [account] = await systemDb().select().from(accounts).where(and(eq(accounts.organizationId, owner.organizationId)));
    expect(account!.primaryDomain).toBeTruthy();

    await requestResearch(owner, account!.id);
    const sources = await systemDb().select().from(accountSources).where(eq(accountSources.accountId, account!.id));
    expect(sources.some((s) => s.provider === "wikidata" || s.provider === "gdelt")).toBe(true);
    for (const s of sources) expect(s.usageNote ?? "").not.toMatch(/fictional/i);
    // Public sources know no people: nothing may be invented.
    expect(await systemDb().$count(contacts, eq(contacts.organizationId, owner.organizationId))).toBe(0);
    const signals = await systemDb().select().from(buyingSignals).where(eq(buyingSignals.organizationId, owner.organizationId));
    for (const s of signals) expect(s.status).toBe("pending_review");
  });
});
