import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { auditLogs, serviceAccounts } from "@/db/schema";
import { createContact } from "@/modules/contacts/service";
import { upsertCommitteeMember } from "@/modules/accounts/committee";
import { createAccount } from "@/modules/accounts/service";
import { createServiceAccount, revokeServiceAccount } from "@/modules/mcp/keys";
import { handleMcp } from "@/modules/mcp/server";
import { TOOLS } from "@/modules/mcp/tools";
import { createTopic, recordObservations } from "@/modules/intent/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);

type Rpc = { result: { isError?: boolean; tools: { name: string; annotations: { readOnlyHint: boolean } }[]; content: { text: string }[] } };
let nextId = 1;
async function rpc(key: string | null, method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  const res = await handleMcp(new Request("http://localhost:3000/api/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
  }));
  return { status: res.status, body: (await res.json().catch(() => null)) as Rpc | null };
}
const call = (key: string, name: string, args: unknown) => rpc(key, "tools/call", { name, arguments: args });
const text = (r: { body: Rpc | null }) => r.body!.result.content[0]!.text;

describe("MCP service accounts", () => {
  it("is admin-only, stores only a hash and shows the key once", async () => {
    await expectCode(createServiceAccount(await org.as("marketer"), { name: "nope", role: "analyst", expiresInDays: 30 }), "FORBIDDEN");
    const admin = await org.as("owner");
    const { id, key } = await createServiceAccount(admin, { name: "k1", role: "analyst", expiresInDays: 30 });
    const [row] = await systemDb().select().from(serviceAccounts).where(eq(serviceAccounts.id, id));
    expect(row!.keyHash).not.toContain(key);
    expect(JSON.stringify(row)).not.toContain(key);
  });
  it("rejects missing, malformed, revoked and expired keys with the same 401", async () => {
    const admin = await org.as("owner");
    expect((await rpc(null, "tools/list")).status).toBe(401);
    expect((await rpc("kge_nonsense", "tools/list")).status).toBe(401);
    const { id, key } = await createServiceAccount(admin, { name: "revoked", role: "analyst", expiresInDays: 30 });
    expect((await rpc(key, "tools/list")).status).toBe(200);
    await revokeServiceAccount(admin, id);
    expect((await rpc(key, "tools/list")).status).toBe(401);
    const { id: eid, key: ekey } = await createServiceAccount(admin, { name: "expired", role: "analyst", expiresInDays: 1 });
    await systemDb().update(serviceAccounts).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(serviceAccounts.id, eid));
    expect((await rpc(ekey, "tools/list")).status).toBe(401);
  });
});

describe("MCP tools", () => {
  it("lists only read-only tools and rejects browser origins and non-POST", async () => {
    const { key } = await createServiceAccount(await org.as("owner"), { name: "list", role: "analyst", expiresInDays: 30 });
    const r = await rpc(key, "tools/list");
    const names = r.body!.result.tools.map((t) => t.name);
    expect(names).toEqual(TOOLS.map((t) => t.name));
    expect(r.body!.result.tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
    expect((await rpc(key, "tools/list", {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await handleMcp(new Request("http://localhost:3000/api/mcp", { method: "GET", headers: { authorization: `Bearer ${key}` } }))).status).toBe(405);
  });

  it("returns tenant-bound, sourced data and audits each call without argument values", async () => {
    const marketer = await org.as("marketer");
    const { key } = await createServiceAccount(await org.as("owner"), { name: "data", role: "analyst", expiresInDays: 30 });
    const domain = `mcp-${uniq()}.example`;
    const acc = await createAccount(marketer, { legalName: `Mcp Visible ${uniq()}`, domain, technologies: [] });
    const topic = await createTopic(marketer, { name: `MCP topic ${uniq()}`, keywords: [] });
    await recordObservations(marketer, { topicId: topic.id, observations: [{ domain, score: 66, observedAt: new Date(Date.now() - 3600_000), sourceType: "first_party", sourceName: "Site analytics" }] });

    const search = JSON.parse(text(await call(key, "search_companies", { filter: { field: "domain", op: "eq", value: domain } })));
    expect(search.result.companies).toHaveLength(1);
    expect(search.retrievedAt).toBeTruthy();
    const trends = JSON.parse(text(await call(key, "get_topic_trends", { topicId: topic.id })));
    expect(trends.result.results[0]).toMatchObject({ score: 66, sourceName: "Site analytics", trend: "new" });
    const profile = JSON.parse(text(await call(key, "get_company_profile", { accountId: acc.accountId })));
    expect(profile.result.account.domain).toBe(domain);
    expect(profile.result.contacts).toBeUndefined();

    const logs = await systemDb().select().from(auditLogs).where(eq(auditLogs.action, "mcp.tool_call"));
    const mine = logs.filter((l) => l.organizationId === org.organizationId);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(mine)).not.toContain(domain);
    expect(mine.every((l) => l.actorType === "agent")).toBe(true);
  });

  it("cannot reach another tenant's records and reports validation and not-found as tool errors", async () => {
    const outsider = await otherOrganization();
    const theirs = await createAccount(outsider, { legalName: `Other Tenant ${uniq()}`, domain: `other-${uniq()}.example`, technologies: [] });
    const { key } = await createServiceAccount(await org.as("owner"), { name: "iso", role: "analyst", expiresInDays: 30 });
    const r = await call(key, "get_company_profile", { accountId: theirs.accountId });
    expect(r.body!.result.isError).toBe(true);
    expect(text(r)).toContain("NOT_FOUND");
    const bad = await call(key, "get_company_profile", { accountId: "not-a-uuid" });
    expect(bad.body!.result.isError).toBe(true);
    const own = JSON.parse(text(await call(key, "search_companies", { filter: { field: "domain", op: "contains", value: "other-" } })));
    expect(own.result.companies).toHaveLength(0);
  });

  it("masks contact names for keys whose role cannot read personal data", async () => {
    const { key } = await createServiceAccount(await org.as("owner"), { name: "mask", role: "analyst", expiresInDays: 30 });
    const marketer = await org.as("marketer");
    const acc = await createAccount(marketer, { legalName: `Mask Co ${uniq()}`, domain: `mask-${uniq()}.example`, technologies: [] });
    const contact = await createContact(marketer, { accountId: acc.accountId, fullName: "Jordan Example", jobTitle: "CIO", sourceNote: "Entered in test" });
    await upsertCommitteeMember(marketer, acc.accountId, { contactId: contact.id, role: "economic_buyer", status: "identified", confidence: 0.7 });
    const g = JSON.parse(text(await call(key, "map_buying_group", { accountId: acc.accountId }))).result;
    expect(g.members).toHaveLength(1);
    expect(g.members[0].contactName).toBe("Jordan •••");
    expect(JSON.stringify(g)).not.toContain("Example");
  });
});
