import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { accounts, accountSources, auditLogs } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount } from "@/modules/accounts/service";
import { setBudget } from "@/modules/enrichment/budget";
import { enrichAccountFirmographics, getFirmographicWaterfall, setFirmographicWaterfall } from "@/modules/enrichment/firmographics";
import { getWaterfall, listAttempts, attemptsQuery } from "@/modules/enrichment/service";
import { setContactProviders, setFirmographicProviders, type FirmographicProvider, type Firmographics } from "@/modules/integrations/providers";
import { enrichContacts } from "@/modules/accounts/research";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => { setFirmographicProviders(undefined); setContactProviders(undefined); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const reason = "test";

const provider = (id: string, impl: (domain: string) => Promise<unknown>, cost = 0): FirmographicProvider & { calls: number } => {
  const p = { calls: 0, meta: { id, displayName: id, simulated: false, capabilities: ["firmographic_enrichment" as const], costPerRecordUsd: cost, rateLimitPerMin: 60 }, async firmographics(d: string) { p.calls++; return impl(d) as Promise<Firmographics | null>; } };
  return p;
};
const full: Firmographics = { ref: "r1", industry: "Logistics", employeeBand: "1001-5000", countryCode: "in", technologies: ["Power BI", "Azure"], confidence: 0.8 };

async function bare(extra: Record<string, unknown> = {}) {
  const ctx = await org.as("marketer");
  const { accountId } = await createAccount(ctx, { legalName: `Firmo ${uniq()}`, domain: `firmo-${uniq()}.example`, technologies: [], ...extra });
  return accountId;
}
const row = (id: string) => withTenant(org.organizationId, async (tx) => (await tx.select().from(accounts).where(eq(accounts.id, id)))[0]!);
const key = () => `k-${uniq()}`;

describe("firmographic waterfall", () => {
  it("fills empty fields, keeps provenance and audits what changed", async () => {
    const id = await bare();
    const before = await row(id);
    setFirmographicProviders([provider("fp", async () => ({ ...full, legalName: "Totally Different Ltd" }))]);
    const r = await enrichAccountFirmographics(org.organizationId, id, { runKey: key() });
    expect(r).toMatchObject({ status: "complete", stillMissing: [] });
    expect(r.filled.sort()).toEqual(["countryCode", "employeeBand", "industry", "technologies"]);
    const after = await row(id);
    expect(after).toMatchObject({ industry: "Logistics", employeeBand: "1001-5000", countryCode: "IN", technologies: ["Power BI", "Azure"] });
    expect(after.legalName).toBe(before.legalName); // never renamed by a provider
    const src = await withTenant(org.organizationId, (tx) => tx.select().from(accountSources).where(eq(accountSources.accountId, id)));
    expect(src.find((s) => s.provider === "fp")).toMatchObject({ externalRecordId: "r1:firmographics", confidence: 0.8 });
    const log = await withTenant(org.organizationId, (tx) => tx.select({ d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "account.firmographics_filled")));
    expect(JSON.stringify(log)).toContain("employeeBand");
  });

  it("never overwrites an existing value", async () => {
    const id = await bare({ industry: "Insurance", countryCode: "AE", technologies: ["Oracle"] });
    setFirmographicProviders([provider("fp", async () => full)]);
    const r = await enrichAccountFirmographics(org.organizationId, id, { runKey: key() });
    expect(r.filled).toEqual(["employeeBand"]);
    expect(await row(id)).toMatchObject({ industry: "Insurance", countryCode: "AE", technologies: ["Oracle"], employeeBand: "1001-5000" });
  });

  it("stops once nothing is missing and falls through failing or empty providers", async () => {
    const id = await bare();
    const down = provider("down", async () => { throw new AppErrorLike(); });
    const nothing = provider("nothing", async () => null);
    const good = provider("good", async () => full);
    const never = provider("never", async () => full);
    setFirmographicProviders([down, nothing, good, never]);
    const owner = await org.as("owner");
    await setFirmographicWaterfall(owner, { steps: [down, nothing, good, never].map((p) => ({ providerId: p.meta.id, enabled: true })) });
    const r = await enrichAccountFirmographics(org.organizationId, id, { runKey: key() });
    expect(r.providers.map((p) => `${p.providerId}:${p.status}`)).toEqual(["down:error", "nothing:empty", "good:success"]);
    expect(never.calls).toBe(0);
  }, 30_000);

  it("ignores low-confidence and malformed records", async () => {
    const low = await bare();
    setFirmographicProviders([provider("fp", async () => ({ ...full, confidence: 0.3 }))]);
    expect((await enrichAccountFirmographics(org.organizationId, low, { runKey: key() })).filled).toEqual([]);
    const bad = await bare();
    setFirmographicProviders([provider("fp", async () => ({ ...full, employeeBand: "lots of people", countryCode: "India" }))]);
    const r = await enrichAccountFirmographics(org.organizationId, bad, { runKey: key() });
    expect(r.filled).toEqual([]); // the whole record is rejected rather than partly trusted
    expect(await row(bad)).toMatchObject({ employeeBand: null });
  });

  it("is safe to replay with the same run key", async () => {
    const id = await bare();
    const p = provider("fp", async () => ({ ...full, technologies: undefined }));
    setFirmographicProviders([p]);
    const k = key();
    await enrichAccountFirmographics(org.organizationId, id, { runKey: k });
    const again = await enrichAccountFirmographics(org.organizationId, id, { runKey: k });
    expect(p.calls).toBe(1);
    expect(again.providers[0]).toMatchObject({ replayed: true });
    const attempts = await listAttempts(await org.as("owner"), attemptsQuery.parse({ accountId: id }));
    expect(attempts.filter((a) => a.stage === "firmographics")).toHaveLength(1);
  });

  it("reports why it did nothing", async () => {
    setFirmographicProviders([provider("fp", async () => full)]);
    const done = await bare({ industry: "X1", countryCode: "IN", employeeBand: "11-50", technologies: ["A"] });
    const p2 = provider("fp2", async () => full);
    setFirmographicProviders([p2]);
    expect((await enrichAccountFirmographics(org.organizationId, done, { runKey: key() })).status).toBe("complete");
    expect(p2.calls).toBe(0);
    setFirmographicProviders([]);
    expect((await enrichAccountFirmographics(org.organizationId, await bare(), { runKey: key() })).status).toBe("no_provider");
  });

  it("respects the shared daily budget", async () => {
    const owner = await org.as("owner");
    const p = provider("paid", async () => full, 0.5);
    setFirmographicProviders([p]);
    await setBudget(owner, { perRunUsd: 0.25, dailyUsd: 100, autoReverify: false, reason });
    const r = await enrichAccountFirmographics(org.organizationId, await bare(), { runKey: key() });
    expect(r.providers[0]).toMatchObject({ status: "skipped_budget" });
    expect(p.calls).toBe(0);
    await setBudget(owner, { perRunUsd: 1, dailyUsd: 0, autoReverify: false, reason });
    expect((await enrichAccountFirmographics(org.organizationId, await bare(), { runKey: key() })).status).toBe("budget_exhausted");
    await setBudget(owner, { perRunUsd: 1, dailyUsd: 20, autoReverify: false, reason });
  });
});

describe("configuration and integration", () => {
  it("keeps the firmographic and contact waterfalls separate and permissioned", async () => {
    setFirmographicProviders([provider("fp", async () => full)]);
    await expectCode(setFirmographicWaterfall(await org.as("marketer"), { steps: [{ providerId: "fp", enabled: true }] }), "FORBIDDEN");
    const owner = await org.as("owner");
    await expectCode(setFirmographicWaterfall(owner, { steps: [{ providerId: "ghost", enabled: true }] }), "VALIDATION_ERROR");
    await setFirmographicWaterfall(owner, { steps: [{ providerId: "fp", enabled: false }] });
    expect((await getFirmographicWaterfall(owner)).find((s) => s.providerId === "fp")?.enabled).toBe(false);
    expect((await getWaterfall(owner)).some((s) => s.providerId === "fp")).toBe(false);
    const other = await otherOrganization();
    expect((await getFirmographicWaterfall(other)).find((s) => s.providerId === "fp")?.enabled).toBe(true); // per organization
    await setFirmographicWaterfall(owner, { steps: [{ providerId: "fp", enabled: true }] });
  });

  it("runs before contact enrichment in the durable enrichment step", async () => {
    setContactProviders([]);
    setFirmographicProviders([provider("fp", async () => full)]);
    const id = await bare();
    await expect(enrichContacts(org.organizationId, id, key())).rejects.toThrow(); // no contact provider is enabled
    expect((await row(id)).industry).toBe("Logistics"); // but company data was still filled first
  });
});

class AppErrorLike extends Error { code = "PROVIDER_UNAVAILABLE"; }
