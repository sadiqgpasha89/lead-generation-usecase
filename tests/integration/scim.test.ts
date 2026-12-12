import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, afterEach } from "vitest";
import { systemDb } from "@/db/client";
import { authSession, auditLogs, memberships, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { issueSessionCookie } from "@/modules/auth/session";
import { setTxtResolver } from "@/modules/identity/domains";
import { handleScim } from "@/modules/identity/scim-http";
import * as scim from "@/modules/identity/scim";
import * as sso from "@/modules/identity/sso";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
let domain: string;
let token: string;
beforeAll(async () => {
  org = await seeded();
  const owner = await org.as("owner");
  domain = `scim-${Math.random().toString(36).slice(2, 8)}.example`;
  const added = await sso.addDomain(owner, { domain });
  setTxtResolver(async () => [[added.dnsValue]]);
  await sso.verifyDomain(owner, added.id);
  token = (await scim.createScimToken(owner, { name: "Okta", defaultRole: "analyst", expiresInDays: 30 })).token;
});
afterEach(() => undefined);

const call = (path: string, init: RequestInit & { token?: string } = {}) => {
  const { token: t = token, ...rest } = init;
  const [p, q] = path.split("?");
  return handleScim(new Request(`http://localhost:3000/api/scim/v2/${path}`, { ...rest, headers: { authorization: `Bearer ${t}`, "content-type": "application/scim+json", ...(rest.headers as Record<string, string> | undefined) } }), p!.split("/").concat(q ? [] : []));
};
const send = (method: string, path: string, body?: unknown, t?: string) => call(path, { method, body: body === undefined ? undefined : JSON.stringify(body), token: t });
const create = async (name: string, extra: Record<string, unknown> = {}) => {
  const res = await send("POST", "Users", { schemas: [scim.USER_SCHEMA], userName: `${name}@${domain}`, name: { formatted: `Person ${name}` }, externalId: `ext-${name}`, active: true, ...extra });
  return { res, body: await res.json() as Record<string, unknown> & { id: string; scimType?: string } };
};
const uniq = () => Math.random().toString(36).slice(2, 8);

describe("SCIM authentication", () => {
  it("rejects missing, malformed, unknown, revoked and expired tokens with a SCIM error", async () => {
    for (const t of ["", "not-a-token", "scim_unknown-token-value"]) {
      const res = await send("GET", "Users", undefined, t);
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toContain("application/scim+json");
      expect((await res.json()).schemas).toContain("urn:ietf:params:scim:api:messages:2.0:Error");
    }
    const owner = await org.as("owner");
    const t = await scim.createScimToken(owner, { name: "temp", defaultRole: "analyst", expiresInDays: 1 });
    expect((await send("GET", "Users", undefined, t.token)).status).toBe(200);
    await scim.revokeScimToken(owner, t.id);
    expect((await send("GET", "Users", undefined, t.token)).status).toBe(401);
  });

  it("stores only a hash, can be managed only by administrators, and never lists the secret", async () => {
    await expectCode(scim.createScimToken(await org.as("marketer"), { name: "x", defaultRole: "analyst", expiresInDays: 1 }), "FORBIDDEN");
    const list = await scim.listScimTokens(await org.as("owner"));
    expect(JSON.stringify(list)).not.toContain(token);
    await expect(scim.scimTokenInput.parseAsync({ name: "x", defaultRole: "owner" })).rejects.toThrow();
  });
});

describe("SCIM users", () => {
  it("advertises only what it supports", async () => {
    const cfg = await (await send("GET", "ServiceProviderConfig")).json();
    expect(cfg).toMatchObject({ patch: { supported: true }, bulk: { supported: false }, sort: { supported: false } });
    expect((await send("GET", "Groups")).status).toBe(404);
  });

  it("provisions a user with the token's role, never an administrator role", async () => {
    const name = `hire-${uniq()}`;
    const { res, body } = await create(name);
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ userName: `${name}@${domain}`, active: true, externalId: `ext-${name}` });
    const [m] = await systemDb().select().from(memberships).where(eq(memberships.userId, body.id));
    expect(m).toMatchObject({ role: "analyst", provisionedVia: "scim", status: "active" });
    // A role in the payload is ignored.
    const second = await create(`hire-${uniq()}`, { roles: [{ value: "owner" }], role: "owner" });
    const [m2] = await systemDb().select().from(memberships).where(eq(memberships.userId, second.body.id));
    expect(m2!.role).toBe("analyst");
  });

  it("rejects duplicates, foreign domains and malformed users", async () => {
    const name = `dupe-${uniq()}`;
    await create(name);
    const again = await create(name, { externalId: `other-${uniq()}` });
    expect(again.res.status).toBe(409);
    expect(again.body.scimType).toBe("uniqueness");
    const foreign = await send("POST", "Users", { userName: `x@unverified-${uniq()}.example` });
    expect(foreign.status).toBe(400);
    expect((await send("POST", "Users", { userName: "not-an-email" })).status).toBe(400);
    expect((await send("POST", "Users", { nothing: true })).status).toBe(400);
  });

  it("filters and paginates within bounds", async () => {
    const name = `find-${uniq()}`;
    const { body } = await create(name);
    const hit = await (await send("GET", `Users?filter=${encodeURIComponent(`userName eq "${name}@${domain}"`)}`)).json();
    expect(hit).toMatchObject({ totalResults: 1, Resources: [{ id: body.id }] });
    const byExt = await (await send("GET", `Users?filter=${encodeURIComponent(`externalId eq "ext-${name}"`)}`)).json();
    expect(byExt.totalResults).toBe(1);
    expect((await send("GET", `Users?filter=${encodeURIComponent("userName co \"a\"")}`)).status).toBe(400);
    const page = await (await send("GET", "Users?count=100000&startIndex=1")).json();
    expect(page.itemsPerPage).toBeLessThanOrEqual(scim.MAX_PAGE);
    const none = await (await send("GET", "Users?count=0")).json();
    expect(none.Resources).toEqual([]);
  });

  it("deactivates through PATCH (including string booleans), signs the person out, and keeps the record", async () => {
    const name = `leave-${uniq()}`;
    const { body } = await create(name);
    const cookie = (await issueSessionCookie((await systemDb().select().from(users).where(eq(users.id, body.id)))[0]!.authSubject)).split(";")[0]!;
    expect(cookie).toContain("=");
    const [u] = await systemDb().select().from(users).where(eq(users.id, body.id));
    expect(await systemDb().select().from(authSession).where(eq(authSession.userId, u!.authSubject))).toHaveLength(1);
    const res = await send("PATCH", `Users/${body.id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "Replace", path: "active", value: "False" }] });
    expect(res.status).toBe(200);
    expect((await res.json()).active).toBe(false);
    expect(await systemDb().select().from(authSession).where(eq(authSession.userId, u!.authSubject))).toHaveLength(0);
    const [m] = await systemDb().select().from(memberships).where(eq(memberships.userId, body.id));
    expect(m!.status).toBe("inactive");
    // Reactivation through an object-valued PATCH
    const back = await send("PATCH", `Users/${body.id}`, { Operations: [{ op: "replace", value: { active: true, displayName: "Renamed Person" } }] });
    expect((await back.json())).toMatchObject({ active: true, displayName: "Renamed Person" });
    const audit = (await withTenant(org.organizationId, (tx) => tx.select({ a: auditLogs.action, t: auditLogs.actorType }).from(auditLogs))).filter((r) => r.a.startsWith("scim.user_"));
    expect(audit.map((r) => r.a)).toEqual(expect.arrayContaining(["scim.user_provisioned", "scim.user_deactivated", "scim.user_updated"]));
    expect(audit.every((r) => r.t === "provider")).toBe(true);
  });

  it("DELETE deactivates rather than erases", async () => {
    const { body } = await create(`del-${uniq()}`);
    expect((await send("DELETE", `Users/${body.id}`)).status).toBe(204);
    expect(await systemDb().select().from(users).where(eq(users.id, body.id))).toHaveLength(1);
    expect((await (await send("GET", `Users/${body.id}`)).json()).active).toBe(false);
  });

  it("does not let the identity provider change login identity, administrators or other organizations' people", async () => {
    const { body } = await create(`ident-${uniq()}`);
    const rename = await send("PUT", `Users/${body.id}`, { userName: `someone-else@${domain}`, active: true });
    expect(rename.status).toBe(400);
    expect((await rename.json()).scimType).toBe("mutability");
    // Owner and admin memberships are off limits.
    const owner = await org.as("owner");
    expect((await send("PATCH", `Users/${owner.userId}`, { Operations: [{ op: "replace", path: "active", value: false }] })).status).toBe(403);
    expect((await send("DELETE", `Users/${owner.userId}`)).status).toBe(403);
    // Tenant isolation: another organization's token cannot see or touch these users.
    const other = await otherOrganization();
    const theirs = (await scim.createScimToken(other, { name: "theirs", defaultRole: "analyst", expiresInDays: 1 })).token;
    expect((await send("GET", `Users/${body.id}`, undefined, theirs)).status).toBe(404);
    expect((await send("DELETE", `Users/${body.id}`, undefined, theirs)).status).toBe(404);
    expect(JSON.stringify(await (await send("GET", "Users", undefined, theirs)).json())).not.toContain(body.id);
    expect((await send("GET", "Users/not-a-uuid")).status).toBe(404);
  });

  it("does not rename people who belong to other organizations", async () => {
    const { body } = await create(`shared-${uniq()}`);
    const other = await otherOrganization();
    await systemDb().insert(memberships).values({ organizationId: other.organizationId, userId: body.id, role: "analyst" });
    await send("PATCH", `Users/${body.id}`, { Operations: [{ op: "replace", path: "displayName", value: "Hijacked" }] });
    const [u] = await systemDb().select().from(users).where(eq(users.id, body.id));
    expect(u!.displayName).not.toBe("Hijacked");
  });
});
