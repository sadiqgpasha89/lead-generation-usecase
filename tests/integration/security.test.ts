import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { accounts, auditLogs, contacts } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount, exportAccounts, getAccount, importAccounts, listAccounts, accountQuery } from "@/modules/accounts/service";
import { acceptInvitation, invite, listAudit, updateMember } from "@/modules/admin/service";
import { auth } from "@/modules/auth/auth";
import { getCampaign, listCampaigns } from "@/modules/campaigns/service";
import { eraseContact, getContact, listContacts } from "@/modules/contacts/service";
import { setOutboundPaused } from "@/modules/governance/kill-switch";
import { isSuppressed } from "@/modules/governance/suppression";
import { handleApi } from "@/server/api";
import { demoEmail } from "@/modules/admin/demo-seed";
import { ctxFor, expectCode, otherOrganization, PASSWORD, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("tenant isolation", () => {
  it("hides another organisation's records behind not-found", async () => {
    const outsider = await otherOrganization();
    const mine = await org.as("owner");
    const [account] = (await listAccounts(mine, accountQuery.parse({}))).rows;
    const [campaign] = await listCampaigns(mine);
    const [contact] = (await listContacts(mine, { page: 1 })).rows;
    await expectCode(getAccount(outsider, account!.id), "NOT_FOUND");
    await expectCode(getCampaign(outsider, campaign!.campaign.id), "NOT_FOUND");
    await expectCode(getContact(outsider, contact!.id), "NOT_FOUND");
    expect((await listAccounts(outsider, accountQuery.parse({}))).rows).toEqual([]);
    expect((await exportAccounts(outsider, accountQuery.parse({}))).trim().split("\n")).toHaveLength(1);
  });
  it("enforces row level security even when a query forgets to filter", async () => {
    const outsider = await otherOrganization();
    for (const table of ["target_accounts", "contacts", "campaigns", "outreach_messages", "replies", "audit_logs", "users"]) {
      const result = await withTenant(outsider.organizationId, (tx) => tx.execute(sql.raw(`select count(*)::int as n from ${table} ${table === "users" ? "where email like '%@demo.example'" : table === "audit_logs" ? `where organization_id = '${org.organizationId}'` : ""}`)));
      expect((result as unknown as { rows: { n: number }[] }).rows[0]!.n, table).toBe(0);
    }
  });
  it("refuses writes for another organisation", async () => {
    const outsider = await otherOrganization();
    await expect(withTenant(outsider.organizationId, (tx) => tx.insert(accounts).values({ organizationId: org.organizationId, legalName: "x", normalizedName: "x" }))).rejects.toThrow();
    const changed = await withTenant(outsider.organizationId, (tx) => tx.update(accounts).set({ legalName: "stolen" }).returning({ id: accounts.id }));
    expect(changed).toEqual([]);
  });
  it("keeps the audit log append-only for the application role", async () => {
    await expect(withTenant(org.organizationId, (tx) => tx.delete(auditLogs))).rejects.toThrow();
    await expect(withTenant(org.organizationId, (tx) => tx.update(auditLogs).set({ action: "x" }))).rejects.toThrow();
  });
});

describe("authorization", () => {
  it("denies mutations and exports to read-only roles", async () => {
    const auditor = await org.as("auditor");
    await expectCode(createAccount(auditor, { legalName: "New Co", technologies: [] }), "FORBIDDEN");
    await expectCode(setOutboundPaused(auditor, true, "nope"), "FORBIDDEN");
    await expectCode(exportAccounts(auditor, accountQuery.parse({})), "FORBIDDEN");
    await expectCode(listAudit(await org.as("marketer"), {}), "FORBIDDEN");
    expect((await listAudit(auditor, {})).rows.length).toBeGreaterThan(0);
  });
  it("masks personal data for roles without access", async () => {
    const rows = (await listContacts(await org.as("analyst"), { page: 1 })).rows;
    expect(rows.every((r) => r.email === null || r.email.includes("•"))).toBe(true);
    expect((await listContacts(await org.as("marketer"), { page: 1 })).rows.some((r) => r.email?.includes(".a@"))).toBe(true);
  });
  it("invites a member once, stores no token and protects ownership", async () => {
    const owner = await org.as("owner");
    const { inviteUrl } = await invite(owner, { email: "new.person@demo.example", role: "marketer" });
    const token = inviteUrl.split("/invite/")[1]!;
    await acceptInvitation({ token, name: "New Person", password: PASSWORD });
    await expectCode(acceptInvitation({ token, name: "Again", password: PASSWORD }), "NOT_FOUND");
    await expectCode(updateMember(owner, owner.userId, { status: "inactive" }), "CONFLICT");
  });
});

describe("accounts and privacy", () => {
  it("previews imports without writing and never merges conflicting companies", async () => {
    const ctx = await org.as("marketer");
    const before = (await listAccounts(ctx, accountQuery.parse({ limit: 100 }))).rows.length;
    const csv = "company,domain,country\nZephyr Test Co,zephyr.example,IN\nAravali Freight Systems,aravali-other.example,IN\nAravali Renamed,aravalifreight.example,IN\nBad,not a domain,IN\n";
    const preview = await importAccounts(ctx, csv, false);
    expect(preview).toMatchObject({ inserted: 1, review: 1, duplicates: 1, rejected: 1, committed: false });
    expect((await listAccounts(ctx, accountQuery.parse({ limit: 100 }))).rows).toHaveLength(before);
    expect(await importAccounts(ctx, csv, true)).toMatchObject({ inserted: 1, committed: true });
    expect(await importAccounts(ctx, csv, true)).toMatchObject({ inserted: 0 });
  });
  it("paginates with a cursor without overlap", async () => {
    const ctx = await org.as("marketer");
    const first = await listAccounts(ctx, accountQuery.parse({ limit: 5 }));
    const second = await listAccounts(ctx, accountQuery.parse({ limit: 5, cursor: first.nextCursor! }));
    expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(first.rows.length + second.rows.length);
    expect(first.rows[0]!.signalCount).toBeGreaterThanOrEqual(0);
    await expectCode(listAccounts(ctx, accountQuery.parse({ cursor: "junk" })), "VALIDATION_ERROR");
  });
  it("erases personal data but keeps the opt-out", async () => {
    const owner = await org.as("owner");
    const [target] = await systemDb().select().from(contacts).where(eq(contacts.organizationId, org.organizationId)).limit(1);
    await eraseContact(owner, target!.id, "Data subject request");
    const [after] = await systemDb().select().from(contacts).where(eq(contacts.id, target!.id));
    expect(after).toMatchObject({ businessEmail: null, fullName: "Erased contact" });
    expect(await withTenant(org.organizationId, (tx) => isSuppressed(tx, org.organizationId, { id: "00000000-0000-0000-0000-000000000000", businessEmail: target!.businessEmail }))).toBe(true);
  });
});

describe("HTTP API", () => {
  const call = (path: string, init: RequestInit = {}) => handleApi(new Request(`http://localhost:3000/api/v1/${path}`, init), path.split("?")[0]!.split("/"));
  const cookieFor = async (role: Parameters<typeof ctxFor>[1]) => {
    const response = await auth().api.signInEmail({ body: { email: demoEmail(role), password: PASSWORD }, asResponse: true });
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  };
  const post = (cookie: string, body: unknown, origin = "http://localhost:3000"): RequestInit => ({ method: "POST", headers: { cookie, origin, host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(body) });

  it("requires authentication and a same-origin mutation", async () => {
    expect((await call("accounts")).status).toBe(401);
    const cookie = await cookieFor("owner");
    expect((await call("accounts", { headers: { cookie } })).status).toBe(200);
    expect((await call("system/outbound/pause", post(cookie, { reason: "test" }, "https://evil.example"))).status).toBe(403);
  });
  it("validates input and returns the standard error envelope", async () => {
    const response = await call("accounts", post(await cookieFor("marketer"), { legalName: "" }));
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.error).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(body.error.requestId).toMatch(/^req_/);
  });
  it("applies role permissions and hides unknown ids", async () => {
    const cookie = await cookieFor("analyst");
    expect((await call("system/outbound/pause", post(cookie, { reason: "test" }))).status).toBe(403);
    expect((await call("accounts/not-a-uuid", { headers: { cookie } })).status).toBe(404);
    expect((await call("accounts/00000000-0000-0000-0000-000000000000", { headers: { cookie } })).status).toBe(404);
  });
});
