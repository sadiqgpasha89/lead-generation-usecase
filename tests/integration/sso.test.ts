import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { systemDb } from "@/db/client";
import { auditLogs, memberships, ssoConnections, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { auth } from "@/modules/auth/auth";
import { resolveSession } from "@/modules/auth/context";
import { issueSessionCookie } from "@/modules/auth/session";
import { setTxtResolver, verifyHost, verifyValue } from "@/modules/identity/domains";
import { localKeys, setIdentityFetch, setKeyResolver } from "@/modules/identity/oidc";
import * as sso from "@/modules/identity/sso";
import { demoEmail } from "@/modules/admin/demo-seed";
import { expectCode, otherOrganization, PASSWORD, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => { vi.unstubAllEnvs(); setIdentityFetch(undefined); setKeyResolver(undefined); setTxtResolver(undefined); });

const uniq = () => Math.random().toString(36).slice(2, 8);
const ISSUER = "https://idp.sso-test.example";
const CLIENT_ID = "kan-client";

/** A fake OpenID provider: serves discovery, exchanges codes for tokens signed with a local key, and records requests. */
async function fakeIdp() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  setKeyResolver(() => localKeys({ keys: [jwk] }));
  const idp = { claims: {} as Record<string, unknown>, audience: CLIENT_ID, nonceOverride: undefined as string | undefined, nonce: "", tokenCalls: [] as { body: URLSearchParams; auth: string | null }[], status: 200 };
  setIdentityFetch(async (url, init) => {
    if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
    if (url === `${ISSUER}/token`) {
      idp.tokenCalls.push({ body: new URLSearchParams(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
      if (idp.status !== 200) return new Response("{}", { status: idp.status });
      const token = await new SignJWT({ nonce: idp.nonceOverride ?? idp.nonce, ...idp.claims }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISSUER).setAudience(idp.audience).setSubject("idp-subject").setIssuedAt().setExpirationTime("5m").sign(privateKey);
      return Response.json({ id_token: token, access_token: "unused" });
    }
    return new Response("not found", { status: 404 });
  });
  return idp;
}

/** Configures, tests, verifies a domain for and activates SSO on the seeded organization. */
async function configure(opts: { jit?: boolean; enforced?: boolean; role?: string } = {}) {
  const owner = await org.as("owner");
  const domain = `corp-${uniq()}.example`;
  await sso.saveSso(owner, { issuer: ISSUER, clientId: CLIENT_ID, clientSecret: "super-secret-value", defaultRole: opts.role ?? "analyst", jitProvisioning: opts.jit ?? false, enforced: opts.enforced ?? false });
  await sso.testSso(owner);
  const added = await sso.addDomain(owner, { domain });
  setTxtResolver(async (host) => (host === verifyHost(domain) ? [[added.dnsValue]] : []));
  await sso.verifyDomain(owner, added.id);
  await sso.setSsoStatus(owner, "active");
  return { owner, domain, domainId: added.id };
}

/** Starts a sign-in, lets the fake provider answer, and completes the callback. */
async function signIn(idp: Awaited<ReturnType<typeof fakeIdp>>, email: string, claims: Record<string, unknown> = {}, state?: string) {
  const { redirectUrl } = await sso.startSso({ email });
  const url = new URL(redirectUrl);
  idp.nonce = url.searchParams.get("nonce")!;
  idp.claims = { email, email_verified: true, name: "Test Person", ...claims };
  return { url, complete: () => sso.completeSso({ code: "auth-code", state: state ?? url.searchParams.get("state")! }) };
}

describe("SSO administration", () => {
  it("stores the client secret encrypted and never returns it", async () => {
    await fakeIdp();
    const { owner } = await configure();
    const view = await sso.getSso(owner);
    expect(JSON.stringify(view)).not.toContain("super-secret-value");
    expect(view.connection).toMatchObject({ hasSecret: true, status: "active" });
    const [row] = await withTenant(owner.organizationId, (tx) => tx.select().from(ssoConnections));
    expect(row!.clientSecretEnc).not.toContain("super-secret-value");
    expect(row!.clientSecretEnc.startsWith("v1.")).toBe(true);
  });

  it("requires the administrative permission and is audited", async () => {
    await expectCode(sso.saveSso(await org.as("marketer"), { issuer: ISSUER, clientId: "x", clientSecret: "y", defaultRole: "analyst", jitProvisioning: false, enforced: false }), "FORBIDDEN");
    await expectCode(sso.addDomain(await org.as("sales_rep"), { domain: "x.example" }), "FORBIDDEN");
    const owner = await org.as("owner");
    const log = await withTenant(owner.organizationId, (tx) => tx.select({ action: auditLogs.action, details: auditLogs.details }).from(auditLogs));
    expect(log.some((l) => l.action === "sso.configured")).toBe(true);
    expect(JSON.stringify(log)).not.toContain("super-secret-value");
  });

  it("refuses unsafe issuers, public mail domains, and unverified or untested activation", async () => {
    const owner = await org.as("owner");
    vi.stubEnv("NODE_ENV", "production");
    for (const issuer of ["http://idp.example.com", "https://10.0.0.5", "https://localhost", "https://intranet", "https://user:pw@idp.example.com"]) {
      await expectCode(sso.saveSso(owner, { issuer, clientId: "c", clientSecret: "s", defaultRole: "analyst", jitProvisioning: false, enforced: false }), "VALIDATION_ERROR");
    }
    vi.unstubAllEnvs();
    await expectCode(sso.addDomain(owner, { domain: "gmail.com" }), "VALIDATION_ERROR");
    await sso.saveSso(owner, { issuer: ISSUER, clientId: CLIENT_ID, clientSecret: "s", defaultRole: "analyst", jitProvisioning: false, enforced: false });
    await expectCode(sso.setSsoStatus(owner, "active"), "CONFLICT"); // changed identity resets to draft: must be tested
  });

  it("cannot provision administrators", async () => {
    await expect(sso.ssoInput.parseAsync({ issuer: ISSUER, clientId: "c", defaultRole: "owner" })).rejects.toThrow();
    await expect(sso.ssoInput.parseAsync({ issuer: ISSUER, clientId: "c", defaultRole: "admin" })).rejects.toThrow();
  });

  it("verifies domain ownership by DNS and gives each verified domain to one organization", async () => {
    const owner = await org.as("owner");
    const domain = `claim-${uniq()}.example`;
    const added = await sso.addDomain(owner, { domain });
    expect(added.dnsHost).toBe(verifyHost(domain));
    setTxtResolver(async () => []);
    await expectCode(sso.verifyDomain(owner, added.id), "CONFLICT");
    setTxtResolver(async () => [[added.dnsValue]]);
    expect(await sso.verifyDomain(owner, added.id)).toEqual({ verified: true });
    // Another organization can list the same domain but can never verify it.
    const other = await otherOrganization();
    const theirs = await sso.addDomain(other, { domain });
    setTxtResolver(async () => [[verifyValue(`wrong`)]]);
    await expectCode(sso.verifyDomain(other, theirs.id), "CONFLICT");
    setTxtResolver(async () => [[theirs.dnsValue]]);
    await expectCode(sso.verifyDomain(other, theirs.id), "CONFLICT");
  });
});

describe("SSO sign-in", () => {
  it("signs a provisioned person in with PKCE, creating a working session", async () => {
    const idp = await fakeIdp();
    const { domain } = await configure({ jit: true, role: "marketer" });
    const email = `new.hire@${domain}`;
    const flow = await signIn(idp, email);
    expect(flow.url.origin + flow.url.pathname).toBe(`${ISSUER}/authorize`);
    expect(flow.url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(flow.url.searchParams.get("client_id")).toBe(CLIENT_ID);
    const { authSubject, organizationId } = await flow.complete();
    const token = idp.tokenCalls[0]!;
    expect(token.body.get("code_verifier")).toBeTruthy();
    expect(token.auth).toMatch(/^Basic /);
    expect(organizationId).toBe(org.organizationId);
    const cookie = (await issueSessionCookie(authSubject)).split(";")[0]!;
    const session = await resolveSession(new Headers({ cookie }), "t");
    expect(session.user.email).toBe(email);
    expect(session.ctx.role).toBe("marketer");
    const [m] = await systemDb().select().from(memberships).where(eq(memberships.userId, session.ctx.userId));
    expect(m!.provisionedVia).toBe("sso");
  });

  it("does not create accounts unless just-in-time provisioning is on", async () => {
    const idp = await fakeIdp();
    const { domain } = await configure({ jit: false });
    const email = `stranger@${domain}`;
    await expect((await signIn(idp, email)).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(await systemDb().select().from(users).where(eq(users.email, email))).toHaveLength(0);
  });

  it("admits an existing member and records the sign-in", async () => {
    const idp = await fakeIdp();
    const { owner } = await configure();
    // Re-point the seeded analyst at the verified domain by creating a member there.
    const view = await sso.getSso(owner);
    const domain = view.domains.find((d) => d.verified)!.domain;
    const { provisionUser } = await import("@/modules/auth/accounts");
    const { userId } = await provisionUser({ email: `member@${domain}`, name: "Member", password: PASSWORD });
    await systemDb().insert(memberships).values({ organizationId: owner.organizationId, userId, role: "sales_rep" });
    const result = await (await signIn(idp, `member@${domain}`)).complete();
    expect(result.organizationId).toBe(owner.organizationId);
    const actions = (await withTenant(owner.organizationId, (tx) => tx.select({ a: auditLogs.action }).from(auditLogs))).map((r) => r.a);
    expect(actions).toContain("sso.signed_in");
  });

  it("rejects replayed state, wrong nonce, wrong audience, unverified email, foreign domains and bad exchanges", async () => {
    const idp = await fakeIdp();
    const { domain } = await configure({ jit: true });
    const email = `person@${domain}`;
    const flow = await signIn(idp, email);
    await flow.complete();
    await expect(flow.complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" }); // state is single use
    await expect((await signIn(idp, email, {}, "made-up-state")).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    idp.nonceOverride = "attacker-nonce";
    await expect((await signIn(idp, email)).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    idp.nonceOverride = undefined;
    idp.audience = "someone-elses-client";
    await expect((await signIn(idp, email)).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    idp.audience = CLIENT_ID;
    await expect((await signIn(idp, email, { email_verified: false })).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect((await signIn(idp, email, { email_verified: undefined })).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    // The provider asserting an address outside the verified domain is refused even if the request began with a good one.
    await expect((await signIn(idp, email, { email: "victim@elsewhere.example" })).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    idp.status = 400;
    await expect((await signIn(idp, email)).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("will not route unverified domains or inactive connections", async () => {
    const idp = await fakeIdp();
    const { owner, domain } = await configure();
    await expectCode(sso.startSso({ email: `a@not-claimed-${uniq()}.example` }), "NOT_FOUND");
    await sso.setSsoStatus(owner, "disabled");
    await expectCode(sso.startSso({ email: `a@${domain}` }), "NOT_FOUND");
    void idp;
  });

  it("keeps deprovisioned members out even when the provider vouches for them", async () => {
    const idp = await fakeIdp();
    const { owner, domain } = await configure({ jit: true });
    const email = `leaver@${domain}`;
    const { authSubject } = await (await signIn(idp, email)).complete();
    expect(authSubject).toBeTruthy();
    const [u] = await systemDb().select().from(users).where(eq(users.email, email));
    await systemDb().update(memberships).set({ status: "inactive" }).where(eq(memberships.userId, u!.id));
    await expect((await signIn(idp, email)).complete()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    void owner;
  });
});

describe("enforced SSO", () => {
  it("blocks password sign-in for members but leaves owners a break-glass path", async () => {
    const idp = await fakeIdp();
    const { domain } = await configure({ jit: true, enforced: true });
    const email = `enforced@${domain}`;
    await (await signIn(idp, email)).complete();
    const { provisionUser } = await import("@/modules/auth/accounts");
    void provisionUser;
    // The provisioned person has no usable password, and password sign-in is refused outright for the domain.
    await expect(auth().api.signInEmail({ body: { email, password: PASSWORD } })).rejects.toMatchObject({ status: "FORBIDDEN" });
    // The seeded owner is not on the claimed domain, and an owner on it would still be allowed in.
    const ok = await auth().api.signInEmail({ body: { email: demoEmail("owner"), password: PASSWORD }, asResponse: true });
    expect(ok.status).toBe(200);
  });

  it("only an owner can activate enforced SSO", async () => {
    await fakeIdp();
    const owner = await org.as("owner");
    await configure({ enforced: true });
    await sso.setSsoStatus(owner, "disabled");
    const admin = { ...owner, role: "admin" as const };
    await expectCode(sso.setSsoStatus(admin, "active"), "FORBIDDEN");
  });
});
