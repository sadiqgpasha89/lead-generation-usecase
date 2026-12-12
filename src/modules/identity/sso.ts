import { and, asc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { authVerification, memberships, ROLES, ssoConnections, ssoDomains, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { decryptSecret, encryptSecret, randomToken, sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, conflict, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { provisionUser } from "@/modules/auth/accounts";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { emailDomain, normaliseDomain, txtRecordPresent, verifyHost, verifyValue } from "./domains";
import { assertSafeEndpoint, authorizationUrl, discover, exchangeCode, newPkce, newState, verifyIdToken } from "./oidc";

const SECRET_PURPOSE = "sso-client-secret";
/** Identity-provisioned accounts can never be administrators; ownership and admin rights are granted by an owner inside the app. */
export const PROVISIONED_ROLES = ROLES.filter((r) => r !== "owner" && r !== "admin");
const STATE_TTL_MS = 10 * 60_000;
export const redirectUri = (): string => `${env().APP_URL.replace(/\/$/, "")}/api/sso/callback`;

/* ───── administration ───── */
export const ssoInput = z.object({
  issuer: z.string().trim().min(8).max(300), clientId: z.string().trim().min(1).max(300), clientSecret: z.string().min(1).max(2000).optional(),
  defaultRole: z.enum(PROVISIONED_ROLES as [string, ...string[]]).default("analyst"), jitProvisioning: z.boolean().default(false), enforced: z.boolean().default(false),
});

export async function getSso(ctx: Ctx) {
  authorize(ctx, "user:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select().from(ssoConnections).where(eq(ssoConnections.organizationId, ctx.organizationId));
    const domains = await tx.select().from(ssoDomains).where(eq(ssoDomains.organizationId, ctx.organizationId)).orderBy(asc(ssoDomains.domain));
    return {
      redirectUri: redirectUri(),
      connection: row ? { issuer: row.issuer, clientId: row.clientId, hasSecret: true, defaultRole: row.defaultRole, jitProvisioning: row.jitProvisioning, enforced: row.enforced, status: row.status, lastTestedAt: row.lastTestedAt, lastLoginAt: row.lastLoginAt } : null,
      domains: domains.map((d) => ({ id: d.id, domain: d.domain, verified: Boolean(d.verifiedAt), verifiedAt: d.verifiedAt, dnsHost: verifyHost(d.domain), dnsValue: verifyValue(d.verificationToken) })),
    };
  });
}

/** Saving never activates. Any change to the provider identity or secret returns the connection to draft until it is tested again. */
export async function saveSso(ctx: Ctx, input: z.infer<typeof ssoInput>): Promise<void> {
  authorize(ctx, "user:manage");
  assertSafeEndpoint(input.issuer);
  const issuer = input.issuer.replace(/\/$/, "");
  await withTenant(ctx.organizationId, async (tx) => {
    const [existing] = await tx.select().from(ssoConnections).where(eq(ssoConnections.organizationId, ctx.organizationId)).for("update");
    if (!existing && !input.clientSecret) throw invalid("A client secret is required.");
    const identityChanged = !existing || existing.issuer !== issuer || existing.clientId !== input.clientId || Boolean(input.clientSecret);
    const values = {
      issuer, clientId: input.clientId, defaultRole: input.defaultRole as (typeof ROLES)[number], jitProvisioning: input.jitProvisioning, enforced: input.enforced, updatedBy: ctx.userId,
      ...(input.clientSecret ? { clientSecretEnc: encryptSecret(input.clientSecret, env().AUTH_SECRET, SECRET_PURPOSE) } : {}),
      ...(identityChanged ? { status: "draft", lastTestedAt: null } : {}),
    };
    if (existing) await tx.update(ssoConnections).set(values).where(eq(ssoConnections.id, existing.id));
    else await tx.insert(ssoConnections).values({ organizationId: ctx.organizationId, ...values, clientSecretEnc: encryptSecret(input.clientSecret!, env().AUTH_SECRET, SECRET_PURPOSE) });
    await audit(tx, ctx, { action: "sso.configured", objectType: "sso_connection", details: { issuer, clientId: input.clientId, defaultRole: input.defaultRole, jit: input.jitProvisioning, enforced: input.enforced, secretReplaced: Boolean(input.clientSecret), backToDraft: Boolean(existing) && identityChanged } });
  });
}

/** Fetches the provider's discovery document. A successful test is required before activation. */
export async function testSso(ctx: Ctx): Promise<{ authorizationEndpoint: string }> {
  authorize(ctx, "user:manage");
  const row = await withTenant(ctx.organizationId, async (tx) => (await tx.select().from(ssoConnections).where(eq(ssoConnections.organizationId, ctx.organizationId)))[0]);
  if (!row) throw notFound("SSO connection");
  const d = await discover(row.issuer);
  await withTenant(ctx.organizationId, async (tx) => {
    await tx.update(ssoConnections).set({ lastTestedAt: new Date() }).where(eq(ssoConnections.id, row.id));
    await audit(tx, ctx, { action: "sso.tested", objectType: "sso_connection", objectId: row.id });
  });
  return { authorizationEndpoint: d.authorization_endpoint };
}

export async function setSsoStatus(ctx: Ctx, status: "active" | "disabled"): Promise<void> {
  authorize(ctx, "user:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select().from(ssoConnections).where(eq(ssoConnections.organizationId, ctx.organizationId)).for("update");
    if (!row) throw notFound("SSO connection");
    if (status === "active") {
      if (!row.lastTestedAt) throw conflict("Test the connection before activating it.");
      if (row.enforced && ctx.role !== "owner") throw new AppError("FORBIDDEN", "Only an owner can activate SSO that is enforced.");
      const [d] = await tx.select({ n: sql<number>`count(*)::int` }).from(ssoDomains).where(and(eq(ssoDomains.organizationId, ctx.organizationId), isNotNull(ssoDomains.verifiedAt)));
      if (!d?.n) throw conflict("Verify at least one email domain before activating.");
    }
    await tx.update(ssoConnections).set({ status, updatedBy: ctx.userId }).where(eq(ssoConnections.id, row.id));
    await audit(tx, ctx, { action: status === "active" ? "sso.activated" : "sso.disabled", objectType: "sso_connection", objectId: row.id });
  });
}

export const domainInput = z.object({ domain: z.string().trim().min(4).max(253) });

export async function addDomain(ctx: Ctx, input: z.infer<typeof domainInput>) {
  authorize(ctx, "user:manage");
  const domain = normaliseDomain(input.domain);
  if (!domain) throw invalid("Enter a company domain such as example.com. Public mail domains cannot be claimed.");
  const token = randomToken(18);
  return withTenant(ctx.organizationId, async (tx) => {
    const [taken] = await tx.select({ id: ssoDomains.id }).from(ssoDomains).where(and(eq(ssoDomains.organizationId, ctx.organizationId), eq(ssoDomains.domain, domain)));
    if (taken) throw conflict("This domain is already listed.");
    const [row] = await tx.insert(ssoDomains).values({ organizationId: ctx.organizationId, domain, verificationToken: token }).returning({ id: ssoDomains.id });
    await audit(tx, ctx, { action: "sso.domain_added", objectType: "sso_domain", objectId: row!.id, details: { domain } });
    return { id: row!.id, dnsHost: verifyHost(domain), dnsValue: verifyValue(token) };
  });
}

export async function verifyDomain(ctx: Ctx, id: string): Promise<{ verified: boolean }> {
  authorize(ctx, "user:manage");
  const row = await withTenant(ctx.organizationId, async (tx) => (await tx.select().from(ssoDomains).where(and(eq(ssoDomains.organizationId, ctx.organizationId), eq(ssoDomains.id, id))))[0]);
  if (!row) throw notFound("Domain");
  if (row.verifiedAt) return { verified: true };
  if (!(await txtRecordPresent(row.domain, row.verificationToken))) throw conflict(`No matching TXT record found at ${verifyHost(row.domain)} yet. DNS changes can take time to propagate.`);
  return withTenant(ctx.organizationId, async (tx) => {
    try {
      await tx.update(ssoDomains).set({ verifiedAt: new Date() }).where(eq(ssoDomains.id, id));
    } catch {
      throw conflict("Another organization has already verified this domain.");
    }
    await audit(tx, ctx, { action: "sso.domain_verified", objectType: "sso_domain", objectId: id, details: { domain: row.domain } });
    return { verified: true };
  });
}

export async function removeDomain(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "user:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.delete(ssoDomains).where(and(eq(ssoDomains.organizationId, ctx.organizationId), eq(ssoDomains.id, id))).returning({ domain: ssoDomains.domain });
    if (!row) throw notFound("Domain");
    // Without a verified domain an active connection could not route anyone, so it is switched off rather than left half-working.
    const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(ssoDomains).where(and(eq(ssoDomains.organizationId, ctx.organizationId), isNotNull(ssoDomains.verifiedAt)));
    if (!left?.n) await tx.update(ssoConnections).set({ status: "disabled" }).where(and(eq(ssoConnections.organizationId, ctx.organizationId), eq(ssoConnections.status, "active")));
    await audit(tx, ctx, { action: "sso.domain_removed", objectType: "sso_domain", objectId: id, details: { domain: row.domain } });
  });
}

/* ───── sign-in ───── */
const FAILED = "Single sign-on is not available for that email address.";

/** Finds the organisation that verified this email's domain and has an active connection. Routing is a system-level lookup because no tenant is known yet. */
async function routeByEmail(email: string) {
  const domain = emailDomain(email);
  if (!domain) return null;
  const [row] = await systemDb().select({ connection: ssoConnections }).from(ssoDomains)
    .innerJoin(ssoConnections, and(eq(ssoConnections.organizationId, ssoDomains.organizationId), eq(ssoConnections.status, "active")))
    .where(and(eq(ssoDomains.domain, domain), isNotNull(ssoDomains.verifiedAt)));
  return row?.connection ?? null;
}

export const startInput = z.object({ email: z.email().max(200).toLowerCase() });

/** Returns the identity provider URL to redirect the browser to. State, nonce and the PKCE verifier are single-use and expire in 10 minutes. */
export async function startSso(input: z.infer<typeof startInput>): Promise<{ redirectUrl: string }> {
  const connection = await routeByEmail(input.email);
  if (!connection) throw new AppError("NOT_FOUND", FAILED);
  const d = await discover(connection.issuer);
  const state = newState(), nonce = randomToken(18), pkce = newPkce();
  await systemDb().insert(authVerification).values({
    id: randomToken(), identifier: `sso:${sha256(state)}`, value: JSON.stringify({ organizationId: connection.organizationId, nonce, verifier: pkce.verifier }), expiresAt: new Date(Date.now() + STATE_TTL_MS),
  });
  return { redirectUrl: authorizationUrl(d, { clientId: connection.clientId, redirectUri: redirectUri(), state, nonce, challenge: pkce.challenge, loginHint: input.email }) };
}

const stateValue = z.object({ organizationId: z.uuid(), nonce: z.string(), verifier: z.string() });

/** Completes the authorization-code flow. Returns the Better Auth subject to create a session for. Every failure is generic to the caller and logged without personal data. */
export async function completeSso(input: { code: string; state: string }): Promise<{ authSubject: string; organizationId: string }> {
  const fail = (reason: string): never => { log.warn("sso.login_failed", { reason }); throw new AppError("UNAUTHENTICATED", "Single sign-on failed. Try again or contact your administrator."); };
  if (!input.code || !input.state || input.code.length > 4000 || input.state.length > 200) return fail("malformed");
  // Atomic single use: the delete is the claim.
  const [claimed] = await systemDb().delete(authVerification).where(and(eq(authVerification.identifier, `sso:${sha256(input.state)}`), gt(authVerification.expiresAt, new Date()))).returning({ value: authVerification.value });
  const state = claimed ? stateValue.safeParse(safeJson(claimed.value)) : null;
  if (!state?.success) return fail("state");
  const [connection] = await systemDb().select().from(ssoConnections).where(and(eq(ssoConnections.organizationId, state.data.organizationId), eq(ssoConnections.status, "active")));
  if (!connection) return fail("connection_inactive");
  let claims;
  try {
    const d = await discover(connection.issuer);
    const idToken = await exchangeCode(d, { clientId: connection.clientId, clientSecret: decryptSecret(connection.clientSecretEnc, env().AUTH_SECRET, SECRET_PURPOSE), redirectUri: redirectUri(), code: input.code, verifier: state.data.verifier });
    claims = await verifyIdToken(d, idToken, { clientId: connection.clientId, nonce: state.data.nonce });
  } catch (error) {
    return fail(error instanceof AppError ? error.code : "error");
  }
  const domain = emailDomain(claims.email);
  const [verified] = domain ? await systemDb().select({ id: ssoDomains.id }).from(ssoDomains).where(and(eq(ssoDomains.organizationId, connection.organizationId), eq(ssoDomains.domain, domain), isNotNull(ssoDomains.verifiedAt))) : [];
  if (!verified) return fail("domain_not_verified_for_org");

  const db = systemDb();
  const org = connection.organizationId;
  let [user] = await db.select().from(users).where(eq(users.email, claims.email));
  let provisioned = false;
  if (user && user.status !== "active") return fail("user_inactive");
  const [membership] = user ? await db.select().from(memberships).where(and(eq(memberships.organizationId, org), eq(memberships.userId, user.id))) : [];
  if (membership && membership.status !== "active") return fail("membership_inactive"); // deprovisioned people stay out until an administrator restores them
  if (!membership) {
    if (!connection.jitProvisioning) return fail("not_a_member");
    if (!user) {
      const created = await provisionUser({ email: claims.email, name: claims.name ?? claims.email, password: randomToken(32) });
      [user] = await db.select().from(users).where(eq(users.id, created.userId));
    }
    await db.insert(memberships).values({ organizationId: org, userId: user!.id, role: connection.defaultRole, provisionedVia: "sso" }).onConflictDoNothing();
    provisioned = true;
  }
  await withTenant(org, async (tx) => {
    await tx.update(ssoConnections).set({ lastLoginAt: new Date() }).where(eq(ssoConnections.id, connection.id));
    await audit(tx, { organizationId: org, userId: user!.id }, { action: provisioned ? "sso.provisioned_and_signed_in" : "sso.signed_in", objectType: "user", objectId: user!.id, details: { role: provisioned ? connection.defaultRole : membership?.role } });
  });
  return { authSubject: user!.authSubject, organizationId: org };
}

function safeJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}
