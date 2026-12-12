import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { accounts, auditLogs } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount, setAccountStatus } from "@/modules/accounts/service";
import { applySync, connectHubSpot, disconnectHubSpot, getConnection, getCrmContext, previewSync, processHubSpotWebhook, refreshFromCrm } from "@/modules/crm/service";
import { setHubSpotFetch, verifyHubSpotSignature } from "@/modules/crm/hubspot";
import { TOOLS } from "@/modules/mcp/tools";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setHubSpotFetch(undefined));
const uniq = () => Math.random().toString(36).slice(2, 8);

type Company = { id: string; properties: Record<string, string> };
let next = 100; // shared so ids never collide with mappings from earlier tests
/** A small in-memory stand-in for the HubSpot endpoints the connector uses. It records every call. */
function fakeHubSpot(opts: { missing?: string[] } = {}) {
  const companies = new Map<string, Company>();
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  setHubSpotFetch(async (url, init) => {
    const path = url.replace("https://api.hubapi.com", "");
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ method, path, body });
    expect((init.headers as Record<string, string>).authorization).toMatch(/^Bearer /);
    if (path.startsWith("/crm/v3/properties/companies")) return reply({ results: ["kan_fit_score", "kan_top_signal"].filter((n) => !opts.missing?.includes(n)).map((name) => ({ name })) });
    if (method === "POST" && path === "/crm/v3/objects/companies/search") {
      const domain = ((body!.filterGroups as { filters: { value: string }[] }[])[0]!.filters[0]!.value);
      return reply({ total: 0, results: [...companies.values()].filter((c) => c.properties.domain === domain) });
    }
    if (method === "POST" && path === "/crm/v3/objects/companies") { const c = { id: String(next++), properties: body!.properties as Record<string, string> }; companies.set(c.id, c); return reply(c, 201); }
    if (path.startsWith("/crm/v3/objects/companies?limit=")) return reply({ results: [] });
    const m = path.match(/^\/crm\/v3\/objects\/companies\/(\w+)/);
    if (m) {
      const c = companies.get(m[1]!);
      if (!c) return reply({ message: "not found" }, 404);
      if (method === "PATCH") Object.assign(c.properties, (body as { properties: Record<string, string> }).properties);
      return reply(c);
    }
    return reply({}, 404);
  });
  return { companies, calls, writes: () => calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/search")) };
}

async function connected() { await connectHubSpot(await org.as("owner")); }

async function acct(extra: { domain?: string | null; industry?: string } = {}) {
  const m = await org.as("marketer");
  return createAccount(m, { legalName: `HS ${uniq()}`, domain: extra.domain === null ? undefined : (extra.domain ?? `hs-${uniq()}.example`), industry: extra.industry, countryCode: "IN", technologies: [] });
}

describe("HubSpot connection", () => {
  it("connects with permission, reports missing properties, enforces one workspace per credential, and disconnects", async () => {
    fakeHubSpot({ missing: ["kan_top_signal"] });
    const admin = await org.as("owner");
    await expectCode(connectHubSpot(await org.as("marketer")), "FORBIDDEN");
    const r = await connectHubSpot(admin);
    expect(r).toEqual({ connected: true, missingProperties: ["kan_top_signal"] });
    expect((await getConnection(admin)).connection?.status).toBe("connected");
    const other = await otherOrganization();
    await expectCode(connectHubSpot(other), "CONFLICT");
    await disconnectHubSpot(admin);
    expect((await getConnection(admin)).connection).toBeNull();
    await connectHubSpot(other); // credential is free again
    await disconnectHubSpot(other);
    await connectHubSpot(admin);
  });
});

describe("account sync", () => {
  it("previews without writing, creates, then only updates the properties it owns", async () => {
    const hs = fakeHubSpot();
    const admin = await org.as("owner");
    await connectHubSpot(admin);
    const manager = await org.as("sales_manager");
    const a = await acct({ industry: "Logistics" });
    const preview = await previewSync(manager, { accountIds: [a.accountId] });
    expect(preview.items[0]).toMatchObject({ action: "create" });
    expect(preview.items[0]!.create).toMatchObject({ domain: expect.stringContaining(".example"), industry: "Logistics" });
    expect(hs.writes()).toHaveLength(0);

    const applied = await applySync(manager, { accountIds: [a.accountId] }, { pauseMs: 0 });
    expect(applied.results[0]).toMatchObject({ status: "done", action: "create" });
    expect(hs.companies.size).toBe(1);
    const [company] = [...hs.companies.values()];
    expect(JSON.stringify(company)).not.toMatch(/@/); // no personal data or emails are sent

    // A person edits the company in HubSpot; our update must not overwrite their fields.
    company!.properties.name = "Edited in HubSpot";
    company!.properties.industry = "Edited industry";
    company!.properties.kan_fit_score = "1";
    const second = await previewSync(manager, { accountIds: [a.accountId] });
    expect(second.items[0]!.action === "update" || second.items[0]!.action === "skip").toBe(true);
    if (second.items[0]!.action === "update") {
      expect(second.items[0]!.changes.every((c) => ["kan_fit_score", "kan_top_signal"].includes(c.property))).toBe(true);
      await applySync(manager, { accountIds: [a.accountId] }, { pauseMs: 0 });
      expect(company!.properties.name).toBe("Edited in HubSpot");
      expect(company!.properties.industry).toBe("Edited industry");
    }
    const logs = await withTenant(org.organizationId, (tx) => tx.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.objectId, a.accountId)));
    expect(logs.map((l) => l.action)).toContain("crm.company_created");
  });

  it("blocks excluded, domain-less and ambiguous accounts and never creates duplicates", async () => {
    const hs = fakeHubSpot();
    await connected();
    const admin = await org.as("owner");
    const manager = await org.as("sales_manager");
    const competitor = await acct();
    await setAccountStatus(admin, competitor.accountId, "competitor", "Direct competitor");
    const noDomain = await acct({ domain: null });
    const dup = await acct();
    const [{ domain } = { domain: null }] = await withTenant(org.organizationId, (tx) => tx.select({ domain: accounts.primaryDomain }).from(accounts).where(eq(accounts.id, dup.accountId)));
    hs.companies.set("1", { id: "1", properties: { domain: domain!, name: "A" } });
    hs.companies.set("2", { id: "2", properties: { domain: domain!, name: "B" } });
    const { items } = await previewSync(manager, { accountIds: [competitor.accountId, noDomain.accountId, dup.accountId] });
    expect(items.map((i) => i.action)).toEqual(["blocked", "blocked", "blocked"]);
    const result = await applySync(manager, { accountIds: [competitor.accountId, noDomain.accountId, dup.accountId] }, { pauseMs: 0 });
    expect(result.results.every((r) => r.status === "skipped")).toBe(true);
    expect(hs.writes()).toHaveLength(0);
  });

  it("requires permission and a connection, and validates input", async () => {
    fakeHubSpot();
    const a = await acct();
    await expectCode(previewSync(await org.as("marketer"), { accountIds: [a.accountId] }), "FORBIDDEN");
    await expectCode(previewSync(await org.as("analyst"), { accountIds: [a.accountId] }), "FORBIDDEN");
    const other = await otherOrganization();
    await expectCode(previewSync(other, { accountIds: [a.accountId] }), "VALIDATION_ERROR");
    expect(await getCrmContext(other, (await (async () => { const c = await createAccount(other, { legalName: "Other Co", technologies: [] }); return c.accountId; })()))).toMatchObject({ connected: false });
  });
});

describe("inbound protection and context", () => {
  it("returns live CRM context and protects accounts that HubSpot says are customers", async () => {
    const hs = fakeHubSpot();
    await connected();
    const manager = await org.as("sales_manager");
    const a = await acct();
    await applySync(manager, { accountIds: [a.accountId] }, { pauseMs: 0 });
    const company = [...hs.companies.values()].at(-1)!;
    company.properties.lifecyclestage = "lead";
    expect(await getCrmContext(manager, a.accountId)).toMatchObject({ connected: true, found: true, lifecycleStage: "lead", linkedBySync: true });
    expect((await refreshFromCrm(org.organizationId, a.accountId)).changed).toBe(false);
    company.properties.lifecyclestage = "customer";
    expect((await refreshFromCrm(org.organizationId, a.accountId)).changed).toBe(true);
    const [row] = await withTenant(org.organizationId, (tx) => tx.select({ status: accounts.status }).from(accounts).where(eq(accounts.id, a.accountId)));
    expect(row!.status).toBe("customer");
    company.properties.lifecyclestage = "lead"; // a downgrade in HubSpot must not silently remove local protection
    await refreshFromCrm(org.organizationId, a.accountId);
    expect((await withTenant(org.organizationId, (tx) => tx.select({ status: accounts.status }).from(accounts).where(eq(accounts.id, a.accountId))))[0]!.status).toBe("customer");
    expect(TOOLS.some((t) => t.name === "get_crm_context")).toBe(true);
  });
});

describe("webhook", () => {
  const url = "http://localhost:3000/api/webhooks/hubspot";
  const sign = (body: string, ts: string, secret = "test-client-secret") => createHmac("sha256", secret).update(`POST${url}${body}${ts}`).digest("base64");

  it("verifies signature and timestamp", () => {
    const body = "[]", ts = String(Date.now());
    expect(() => verifyHubSpotSignature({ method: "POST", url, body, timestamp: ts, signature: sign(body, ts) })).not.toThrow();
    expect(() => verifyHubSpotSignature({ method: "POST", url, body, timestamp: ts, signature: sign(body, ts, "wrong") })).toThrow(/signature/i);
    expect(() => verifyHubSpotSignature({ method: "POST", url, body: "[1]", timestamp: ts, signature: sign(body, ts) })).toThrow(/signature/i);
    const old = String(Date.now() - 10 * 60_000);
    expect(() => verifyHubSpotSignature({ method: "POST", url, body, timestamp: old, signature: sign(body, old) })).toThrow(/old/i);
    expect(() => verifyHubSpotSignature({ method: "POST", url, body, timestamp: null, signature: null })).toThrow();
  });

  it("refreshes a mapped company once per event id and ignores unknown companies and other event types", async () => {
    const hs = fakeHubSpot();
    await connected();
    const manager = await org.as("sales_manager");
    const a = await acct();
    await applySync(manager, { accountIds: [a.accountId] }, { pauseMs: 0 });
    const company = [...hs.companies.values()].at(-1)!;
    company.properties.lifecyclestage = "customer";
    const eventId = `evt-${uniq()}`;
    const body = JSON.stringify([
      { eventId, subscriptionType: "company.propertyChange", objectId: Number(company.id), propertyName: "lifecyclestage" },
      { eventId: `evt-${uniq()}`, subscriptionType: "company.propertyChange", objectId: 999999 },
      { eventId: `evt-${uniq()}`, subscriptionType: "contact.creation", objectId: 5 },
    ]);
    const ts = String(Date.now());
    const req = { method: "POST", url, body, timestamp: ts, signature: sign(body, ts) };
    expect(await processHubSpotWebhook(req)).toEqual({ received: 3, processed: 1, ignored: 2 });
    expect((await withTenant(org.organizationId, (tx) => tx.select({ status: accounts.status }).from(accounts).where(eq(accounts.id, a.accountId))))[0]!.status).toBe("customer");
    expect((await processHubSpotWebhook(req)).processed).toBe(0); // redelivery is a no-op
    await expect(processHubSpotWebhook({ ...req, signature: "bad" })).rejects.toMatchObject({ code: "INVALID_SIGNATURE" });
  });
});
