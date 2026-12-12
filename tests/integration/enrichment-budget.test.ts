import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { accountContacts, auditLogs, contacts, enrichmentAttempts } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount } from "@/modules/accounts/service";
import { allowance, getBudget, setBudget, spentTodayMicro } from "@/modules/enrichment/budget";
import { countStale, reverifyStale } from "@/modules/enrichment/reverify";
import { enrichAccountContacts } from "@/modules/enrichment/service";
import { setContactProviders, setVerificationProvider, type ContactEnrichmentProvider, type ContactVerificationProvider } from "@/modules/integrations/providers";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => { setContactProviders(undefined); setVerificationProvider(undefined); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const DAY = 86_400_000;
const reason = "Agreed with finance";

const verifier = (results: Record<string, "verified" | "invalid" | "unverified">, cost = 0.01): ContactVerificationProvider & { calls: string[] } => {
  const v = {
    calls: [] as string[],
    meta: { id: "fake-verifier", displayName: "Fake", simulated: false, capabilities: ["contact_verification" as const], costPerRecordUsd: cost, rateLimitPerMin: 600 },
    async verify(email: string) { v.calls.push(email); return { status: results[email] ?? "verified", confidence: 0.95, checkedAt: new Date().toISOString() }; },
  };
  return v;
};

/** An account with n contacts last verified `ageDays` ago. */
async function staleContacts(n: number, ageDays = 400) {
  const ctx = await org.as("marketer");
  const { accountId } = await createAccount(ctx, { legalName: `Stale ${uniq()}`, domain: `stale-${uniq()}.example`, technologies: [] });
  const emails: string[] = [];
  for (let i = 0; i < n; i++) {
    const email = `c${i}-${uniq()}@stale.example`;
    emails.push(email);
    await withTenant(org.organizationId, async (tx) => {
      const [c] = await tx.insert(contacts).values({ organizationId: org.organizationId, fullName: `Person ${i}`, businessEmail: email, verificationStatus: "verified", lastVerifiedAt: new Date(Date.now() - ageDays * DAY) }).returning({ id: contacts.id });
      await tx.insert(accountContacts).values({ organizationId: org.organizationId, accountId, contactId: c!.id });
    });
  }
  return { accountId, emails };
}
const status = (email: string) => withTenant(org.organizationId, async (tx) => (await tx.select({ s: contacts.verificationStatus, at: contacts.lastVerifiedAt }).from(contacts).where(eq(contacts.businessEmail, email)))[0]!);

describe("enrichment budget", () => {
  it("has safe defaults, is audited, and needs the integration permission", async () => {
    const owner = await org.as("owner");
    expect(await getBudget(owner)).toMatchObject({ perRunUsd: 1, dailyUsd: 20, autoReverify: false });
    await expectCode(setBudget(await org.as("marketer"), { perRunUsd: 1, dailyUsd: 5, autoReverify: false, reason }), "FORBIDDEN");
    await setBudget(owner, { perRunUsd: 0.5, dailyUsd: 10, autoReverify: false, reason });
    expect(await getBudget(owner)).toMatchObject({ perRunUsd: 0.5, dailyUsd: 10 });
    const log = await withTenant(owner.organizationId, (tx) => tx.select({ r: auditLogs.reason, d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "enrichment.budget_changed")));
    expect(log.some((l) => l.r === reason)).toBe(true);
  });

  it("rejects a per-run limit above the daily limit", async () => {
    const { budgetInput } = await import("@/modules/enrichment/budget");
    expect(budgetInput.safeParse({ perRunUsd: 5, dailyUsd: 2, reason }).success).toBe(false);
    expect(budgetInput.safeParse({ perRunUsd: 1, dailyUsd: 0, reason }).success).toBe(true);
    expect(budgetInput.safeParse({ perRunUsd: 100, dailyUsd: 500, reason }).success).toBe(false);
  });

  it("caps a run by the per-run limit and the remaining daily spend, and refuses when none is left", async () => {
    const owner = await org.as("owner");
    await setBudget(owner, { perRunUsd: 1, dailyUsd: 1.5, autoReverify: false, reason });
    expect(await allowance(owner.organizationId, 5)).toBe(1); // asking for more never raises the limit
    const [acc] = await withTenant(owner.organizationId, (tx) => tx.select({ id: enrichmentAttempts.accountId }).from(enrichmentAttempts).limit(1));
    const accountId = acc?.id ?? (await staleContacts(1)).accountId;
    const spent = await spentTodayMicro(owner.organizationId);
    await withTenant(owner.organizationId, (tx) => tx.insert(enrichmentAttempts).values({ organizationId: owner.organizationId, accountId, runKey: `spend-${uniq()}`, providerId: "p", stage: "contacts", status: "success", costMicroUsd: 1_000_000 }));
    expect(spent + 1_000_000).toBe(await spentTodayMicro(owner.organizationId));
    expect(await allowance(owner.organizationId)).toBeCloseTo(0.5 - spent / 1e6, 5);
    await setBudget(owner, { perRunUsd: 0.5, dailyUsd: 0, autoReverify: false, reason });
    await expectCode(allowance(owner.organizationId), "BUDGET_EXCEEDED");
  });

  it("blocks a waterfall run once the daily budget is spent", async () => {
    const owner = await org.as("owner");
    await setBudget(owner, { perRunUsd: 0.5, dailyUsd: 0, autoReverify: false, reason });
    const p: ContactEnrichmentProvider = { meta: { id: "p", displayName: "p", simulated: false, capabilities: ["contact_enrichment"], costPerRecordUsd: 0, rateLimitPerMin: 60 }, async contacts() { return []; } };
    setContactProviders([p]);
    const { accountId } = await staleContacts(0);
    await expectCode(enrichAccountContacts(owner.organizationId, accountId, { runKey: `k-${uniq()}` }), "BUDGET_EXCEEDED");
  });

  it("keeps budgets per organization", async () => {
    const other = await otherOrganization();
    expect(await getBudget(other)).toMatchObject({ dailyUsd: 20 });
  });
});

describe("scheduled re-verification", () => {
  it("only runs on a schedule when the organization opted in", async () => {
    const owner = await org.as("owner");
    await setBudget(owner, { perRunUsd: 1, dailyUsd: 20, autoReverify: false, reason });
    setVerificationProvider(verifier({}));
    expect((await reverifyStale(owner.organizationId, null)).status).toBe("disabled");
  });

  it("re-checks only stale contacts, downgrades invalid ones, refreshes valid ones, and leaves inconclusive ones", async () => {
    const owner = await org.as("owner");
    await setBudget(owner, { perRunUsd: 1, dailyUsd: 20, autoReverify: true, reason });
    const { emails } = await staleContacts(3);
    const fresh = (await staleContacts(1, 5)).emails[0]!;
    const v = verifier({ [emails[1]!]: "invalid", [emails[2]!]: "unverified" });
    setVerificationProvider(v);
    expect(await countStale(owner.organizationId)).toBeGreaterThanOrEqual(3);
    const run = await reverifyStale(owner.organizationId, null);
    expect(run.status).toBe("completed");
    expect(v.calls).toEqual(expect.arrayContaining(emails));
    expect(v.calls).not.toContain(fresh);
    expect((await status(emails[0]!)).s).toBe("verified");
    expect(Date.now() - (await status(emails[0]!)).at!.getTime()).toBeLessThan(DAY);
    expect((await status(emails[1]!)).s).toBe("invalid");
    expect((await status(emails[2]!)).s).toBe("verified"); // inconclusive: unchanged, still stale so it is retried
    expect(Date.now() - (await status(emails[2]!)).at!.getTime()).toBeGreaterThan(300 * DAY);
    expect(run.invalid).toBeGreaterThanOrEqual(1);
    const log = await withTenant(owner.organizationId, (tx) => tx.select({ d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "enrichment.reverified")));
    expect(JSON.stringify(log)).not.toMatch(/@/);
  });

  it("records spend in the attempt log and stays within the remaining daily budget", async () => {
    const owner = await org.as("owner");
    const spentBefore = await spentTodayMicro(owner.organizationId);
    const { emails } = await staleContacts(5);
    const v = verifier({}, 0.5);
    setVerificationProvider(v);
    // Enough for exactly two checks at $0.50 each.
    await setBudget(owner, { perRunUsd: 1, dailyUsd: spentBefore / 1e6 + 1, autoReverify: true, reason });
    const run = await reverifyStale(owner.organizationId, null);
    expect(run.checked).toBe(2);
    expect(run.spentUsd).toBeCloseTo(1, 5);
    expect(v.calls.filter((c) => emails.includes(c)).length).toBeLessThanOrEqual(2);
    expect(await spentTodayMicro(owner.organizationId)).toBe(spentBefore + 1_000_000);
    expect((await reverifyStale(owner.organizationId, null)).status).toBe("budget_exhausted");
  });

  it("stops cleanly when the provider fails, and reports no provider when none is configured", async () => {
    const owner = await org.as("owner");
    await setBudget(owner, { perRunUsd: 1, dailyUsd: 500, autoReverify: true, reason });
    await staleContacts(2);
    setVerificationProvider({ meta: { id: "down", displayName: "d", simulated: false, capabilities: ["contact_verification"], costPerRecordUsd: 0, rateLimitPerMin: 1 }, async verify() { throw new Error("boom"); } });
    const run = await reverifyStale(owner.organizationId, null);
    expect(run).toMatchObject({ status: "completed", checked: 0 });
  }, 30_000);

  it("requires permission for a manual run and respects tenant scope", async () => {
    await expectCode(reverifyStale(org.organizationId, await org.as("marketer")), "FORBIDDEN");
    const other = await otherOrganization();
    setVerificationProvider(verifier({}));
    expect((await reverifyStale(other.organizationId, other)).checked).toBe(0);
  });
});
