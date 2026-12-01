import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/tenant";
import { accounts, contacts, scoreSnapshots } from "@/db/schema";
import { getBuyingCommittee, removeCommitteeMember, upsertCommitteeMember } from "@/modules/accounts/committee";
import { executeDiscovery, importDiscoveryRunSelection, listDiscoverySearches, saveDiscoverySearch, translateNaturalLanguageDiscovery } from "@/modules/discovery/service";
import { demoProviders, setDiscoveryProviders, type AccountDiscoveryProvider } from "@/modules/integrations/providers";
import { explainScoreDelta, listScoreOverrides, overrideAccountScore } from "@/modules/scoring/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setDiscoveryProviders(undefined));

describe("phase 2 discovery hub", () => {
  it("translates natural language criteria, preserves healthy provider results on partial failure, deduplicates, and imports", async () => {
    const marketer = await org.as("marketer");
    const criteria = await translateNaturalLanguageDiscovery(marketer, "Mid-market logistics companies in India and UAE using Power BI");
    expect(criteria.markets).toContain("IN");
    expect(criteria.markets).toContain("AE");
    expect(criteria.industries).toContain("Logistics");
    expect(criteria.technologies).toContain("Power BI");

    const failingProvider: AccountDiscoveryProvider = {
      meta: { id: "flaky_ext", displayName: "Flaky External", simulated: false, capabilities: ["account_discovery"], costPerRecordUsd: 0.1, rateLimitPerMin: 10 },
      async health() { return { ok: false, detail: "Down" }; },
      async search() { throw new Error("Upstream 503"); },
    };
    const customProvider: AccountDiscoveryProvider = {
      meta: { id: "clean_ext", displayName: "Clean External", simulated: false, capabilities: ["account_discovery"], costPerRecordUsd: 0.02, rateLimitPerMin: 60 },
      async health() { return { ok: true, detail: "OK" }; },
      async search() {
        return [{
          ref: "ext:monsoon", legalName: "Monsoon Analytics Pvt Ltd", domain: "monsoonanalytics.example",
          countryCode: "IN", industry: "Logistics", employeeBand: "501-1000", technologies: ["Power BI", "Azure"],
        }];
      },
    };
    setDiscoveryProviders([failingProvider, customProvider, demoProviders]);

    const saved = await saveDiscoverySearch(marketer, { name: "India Logistics BI", naturalLanguagePrompt: "Logistics in India", criteria: { ...criteria, excludeExisting: true, limit: 20 } });
    expect((await listDiscoverySearches(marketer)).some((s) => s.id === saved.id)).toBe(true);

    const run = await executeDiscovery(marketer, { searchId: saved.id, criteria: { ...criteria, excludeExisting: true, limit: 20 }, autoImport: false });
    expect(run.status).toBe("partial");
    expect(run.providerErrors).toHaveLength(1);
    expect(run.results.some((r) => r.domain === "monsoonanalytics.example")).toBe(true);

    const imported = await importDiscoveryRunSelection(marketer, run.id, ["ext:monsoon"]);
    expect(imported.inserted).toBe(1);
    const secondImport = await importDiscoveryRunSelection(marketer, run.id, ["ext:monsoon"]);
    expect(secondImport.duplicates).toBe(1);
  });
});

describe("phase 2 buying committee & score overrides", () => {
  it("maps buying committee roles, surfaces missing critical roles, and isolates by tenant", async () => {
    const marketer = await org.as("marketer");
    const outsider = await otherOrganization();
    const [account] = await withTenant(org.organizationId, (tx) => tx.select().from(accounts).limit(1));
    const [contact] = await withTenant(org.organizationId, (tx) => tx.select().from(contacts).limit(1));

    await expectCode(getBuyingCommittee(outsider, account!.id), "NOT_FOUND");
    const before = await getBuyingCommittee(marketer, account!.id);
    expect(before.missingRoles).toContain("economic_buyer");

    const entry = await upsertCommitteeMember(marketer, account!.id, {
      contactId: contact!.id,
      role: "economic_buyer",
      status: "verified",
      confidence: 0.9,
      evidence: "Confirmed budget owner in discovery note",
    });
    const after = await getBuyingCommittee(marketer, account!.id);
    expect(after.missingRoles).not.toContain("economic_buyer");
    expect(after.coveragePercent).toBeGreaterThan(before.coveragePercent);

    await removeCommitteeMember(marketer, entry.id);
  });

  it("audits manual score overrides and explains score deltas", async () => {
    const marketer = await org.as("marketer");
    const [snapshot] = await withTenant(org.organizationId, (tx) => tx.select().from(scoreSnapshots).where(eq(scoreSnapshots.isLatest, true)).limit(1));
    expect(snapshot).toBeDefined();

    await overrideAccountScore(marketer, snapshot!.accountId, {
      score: 91,
      label: "Sales-ready",
      reason: "Inbound executive referral confirmed active evaluation.",
    });
    const overrides = await listScoreOverrides(marketer, snapshot!.accountId);
    expect(overrides[0]?.override.overrideScore).toBe(91);

    const delta = explainScoreDelta(
      { totalScore: 80, dimensions: [{ key: "icpFit", label: "ICP fit", points: 20 }, { key: "signalStrength", label: "Signals", points: 15 }] },
      { totalScore: 65, dimensions: [{ key: "icpFit", label: "ICP fit", points: 20 }, { key: "signalStrength", label: "Signals", points: 0 }] },
    );
    expect(delta).toContain("+15 pts");
    expect(delta).toContain("Signals (+15)");
  });
});
