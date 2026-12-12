import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createAccount } from "@/modules/accounts/service";
import { enrichAccountContacts, getWaterfall, listAttempts, attemptsQuery, setWaterfall } from "@/modules/enrichment/service";
import { setContactProviders, type ContactEnrichmentProvider } from "@/modules/integrations/providers";
import { AppError } from "@/lib/errors";
import { getDataQuality, overallScore } from "@/modules/quality/service";
import { listContacts, contactQuery } from "@/modules/contacts/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setContactProviders(undefined));
const uniq = () => Math.random().toString(36).slice(2, 8);

type Rec = { ref: string; fullName: string; businessEmail: string | null; jobTitle: string; seniority: string; countryCode: string; verification: "verified" | "provider_reported" | "unverified"; confidence: number };
const rec = (domain: string, n: number, verification: Rec["verification"] = "verified"): Rec => ({
  ref: `r${n}`, fullName: `Person ${n} ${uniq()}`, businessEmail: `p${n}-${uniq()}@${domain}`, jobTitle: "Head of Data", seniority: "director", countryCode: "IN", verification, confidence: 0.8,
});
const fake = (id: string, impl: (domain: string) => Promise<unknown[]>, cost = 0): ContactEnrichmentProvider & { calls: number } => {
  const p = {
    calls: 0,
    meta: { id, displayName: id, simulated: false, capabilities: ["contact_enrichment" as const], costPerRecordUsd: cost, rateLimitPerMin: 60 },
    async contacts(domain: string) { p.calls++; return impl(domain) as Promise<Rec[]>; },
  };
  return p;
};
async function account(domain: string) {
  const ctx = await org.as("marketer");
  return createAccount(ctx, { legalName: `Enrich ${uniq()}`, domain, technologies: [] });
}

describe("enrichment waterfall", () => {
  it("falls through a failing provider, stops once enough usable contacts exist, and records attempts", async () => {
    const domain = `wf-${uniq()}.example`;
    const a = await account(domain);
    const broken = fake("broken", async () => { throw new AppError("PROVIDER_UNAVAILABLE", "down"); });
    const good = fake("good", async (d) => [rec(d, 1), rec(d, 2), rec(d, 3)]);
    const never = fake("never", async () => []);
    setContactProviders([broken, good, never]);
    const result = await enrichAccountContacts(org.organizationId, a.accountId, { runKey: `k-${uniq()}` });
    expect(result.status).toBe("satisfied");
    expect(result.providers.map((p) => [p.providerId, p.status])).toEqual([["broken", "error"], ["good", "success"]]);
    expect(never.calls).toBe(0);
    expect(result.usableContacts).toBe(3);
    const ctx = await org.as("analyst");
    const attempts = await listAttempts(ctx, attemptsQuery.parse({ accountId: a.accountId }));
    expect(attempts.find((x) => x.providerId === "broken")).toMatchObject({ status: "error", errorCode: "PROVIDER_UNAVAILABLE" });
  });

  it("is replay-safe: the same run key does not call completed providers again", async () => {
    const a = await account(`replay-${uniq()}.example`);
    const only = fake("only", async (d) => [rec(d, 1)]);
    setContactProviders([only]);
    const key = `k-${uniq()}`;
    await enrichAccountContacts(org.organizationId, a.accountId, { runKey: key });
    const again = await enrichAccountContacts(org.organizationId, a.accountId, { runKey: key });
    expect(only.calls).toBe(1);
    expect(again.providers[0]).toMatchObject({ replayed: true });
  });

  it("enforces the budget, validates records and merges without duplicating or downgrading", async () => {
    const domain = `bud-${uniq()}.example`;
    const a = await account(domain);
    const dupe = rec(domain, 1, "provider_reported");
    const costly = fake("costly", async () => [dupe, { ref: "bad", fullName: "x" }, { ...rec(domain, 2), businessEmail: `me@gmail.com` }], 0.5);
    const second = fake("second", async () => [{ ...dupe, verification: "unverified" as const, ref: "again" }], 0.5);
    setContactProviders([costly, second]);
    const result = await enrichAccountContacts(org.organizationId, a.accountId, { runKey: `k-${uniq()}`, maxCostUsd: 1.6, targetContacts: 5 });
    // 3 records * 0.5 = 1.5 spent; the second provider would exceed 1.6 so it is skipped.
    expect(result.spentUsd).toBeCloseTo(1.5);
    expect(result.providers[1]?.status).toBe("skipped_budget");
    expect(second.calls).toBe(0);
    expect(result.contactsAccepted).toBe(1);
    expect(result.contactsRejected).toBe(2); // schema-invalid and personal-email records
    const marketer = await org.as("marketer");
    const list = await listContacts(marketer, contactQuery.parse({ q: dupe.fullName }));
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]?.verification).toBe("provider_reported");
  });

  it("reports an account without a domain and refuses to run with no enabled provider", async () => {
    const marketer = await org.as("marketer");
    const noDomain = await createAccount(marketer, { legalName: `NoDomain ${uniq()}`, technologies: [] });
    setContactProviders([fake("p", async () => [])]);
    expect((await enrichAccountContacts(org.organizationId, noDomain.accountId, { runKey: "x" })).status).toBe("no_domain");
    const owner = await org.as("owner");
    await setWaterfall(owner, { steps: [{ providerId: "p", enabled: false }] });
    const a = await account(`off-${uniq()}.example`);
    await expectCode(enrichAccountContacts(org.organizationId, a.accountId, { runKey: "y" }), "PROVIDER_UNAVAILABLE");
  });

  it("restricts waterfall configuration, rejects unknown providers and audits changes", async () => {
    setContactProviders([fake("a", async () => []), fake("b", async () => [])]);
    const marketer = await org.as("marketer");
    await expectCode(setWaterfall(marketer, { steps: [{ providerId: "a", enabled: true }] }), "FORBIDDEN");
    const owner = await org.as("owner");
    await expectCode(setWaterfall(owner, { steps: [{ providerId: "zzz", enabled: true }] }), "VALIDATION_ERROR");
    await expectCode(setWaterfall(owner, { steps: [{ providerId: "a", enabled: true }, { providerId: "a", enabled: false }] }), "VALIDATION_ERROR");
    const steps = await setWaterfall(owner, { steps: [{ providerId: "b", enabled: true }, { providerId: "a", enabled: false }] });
    expect(steps.map((s) => [s.providerId, s.enabled])).toEqual([["b", true], ["a", false]]);
    expect((await getWaterfall(marketer)).map((s) => s.providerId)).toEqual(["b", "a"]);
  });

  it("isolates attempts and quality figures between organisations", async () => {
    const other = await otherOrganization();
    const q = await getDataQuality(other);
    expect(q.accounts.total).toBe(0);
    expect(q.overall).toBeNull();
    expect(q.providers).toHaveLength(0);
    expect((await listAttempts(other, attemptsQuery.parse({}))).length).toBe(0);
  });
});

describe("data quality", () => {
  it("computes reproducible figures and a fixed-formula score", async () => {
    expect(overallScore({ accountCompleteness: 100, contactCompleteness: 50, coverage: 0 }, 10)).toBe(55);
    expect(overallScore({ accountCompleteness: 100, contactCompleteness: 100, coverage: 100 }, 0)).toBeNull();
    const q = await getDataQuality(await org.as("analyst"));
    expect(q.accounts.total).toBeGreaterThan(0);
    expect(q.overall).toBeGreaterThanOrEqual(0);
    expect(q.weakestAccounts.length).toBeGreaterThan(0);
    const sorted = [...q.weakestAccounts].sort((x, y) => x.completeness - y.completeness);
    expect(q.weakestAccounts.map((w) => w.completeness)).toEqual(sorted.map((w) => w.completeness));
    // Regression: correlated subqueries must be bound to the account row, not an unqualified id.
    expect(q.weakestAccounts.some((w) => w.contactCount > 0) || q.coverage.accountsWithUsableContact === 0).toBe(true);
    expect(q.coverage.accountsWithUsableContact + q.coverage.accountsWithout).toBe(q.accounts.total);
  });
});
