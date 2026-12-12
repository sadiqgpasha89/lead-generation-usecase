import { createHash, randomBytes } from "node:crypto";
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { AppError } from "@/lib/errors";

/**
 * OpenID Connect authorization-code flow with PKCE. Written against RFC 6749/7636 and OpenID Connect Core 1.0.
 * Tested against a local fake provider only, never a live identity provider. Verify with your IdP in a staging tenant first.
 */
export type IdentityFetch = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: IdentityFetch = (url, init) => fetch(url, init);
/** Test seam: replace the network. */
export const setIdentityFetch = (f: IdentityFetch | undefined): void => void (fetchImpl = f ?? ((url, init) => fetch(url, init)));

let keySeam: ((jwksUri: string) => JWTVerifyGetKey) | undefined;
/** Test seam: supply signing keys without a network call. */
export const setKeyResolver = (f: ((jwksUri: string) => JWTVerifyGetKey) | undefined): void => void (keySeam = f);
export const localKeys = (jwks: Parameters<typeof createLocalJWKSet>[0]): JWTVerifyGetKey => createLocalJWKSet(jwks);
const remoteKeys = new Map<string, JWTVerifyGetKey>();
const keysFor = (uri: string): JWTVerifyGetKey => {
  if (keySeam) return keySeam(uri);
  let k = remoteKeys.get(uri);
  if (!k) { k = createRemoteJWKSet(new URL(uri), { timeoutDuration: 5_000, cooldownDuration: 30_000 }); remoteKeys.set(uri, k); }
  return k;
};

const isDev = (): boolean => process.env.NODE_ENV !== "production";
/**
 * Endpoints come from an administrator, so they are constrained: https only, and in production no loopback, private or
 * internal-looking hosts. This reduces, but does not eliminate, server-side request forgery risk (DNS can still point elsewhere).
 */
export function assertSafeEndpoint(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new AppError("VALIDATION_ERROR", "The identity provider address is not a valid URL."); }
  const host = url.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (url.username || url.password) throw new AppError("VALIDATION_ERROR", "The identity provider address must not contain credentials.");
  if (loopback && isDev()) return url.protocol === "http:" || url.protocol === "https:" ? url : (() => { throw new AppError("VALIDATION_ERROR", "Use http or https."); })();
  if (url.protocol !== "https:") throw new AppError("VALIDATION_ERROR", "The identity provider must be reached over https.");
  const ipLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
  if (loopback || ipLiteral || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) throw new AppError("VALIDATION_ERROR", "The identity provider must use a public host name.");
  return url;
}

const discoverySchema = z.object({ issuer: z.string(), authorization_endpoint: z.string(), token_endpoint: z.string(), jwks_uri: z.string() });
export type Discovery = z.infer<typeof discoverySchema>;

async function request(url: string, init?: RequestInit): Promise<Response> {
  assertSafeEndpoint(url);
  try {
    return await fetchImpl(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new AppError("PROVIDER_UNAVAILABLE", "The identity provider could not be reached.");
  }
}

export async function discover(issuer: string): Promise<Discovery> {
  const base = assertSafeEndpoint(issuer).toString().replace(/\/$/, "");
  const res = await request(`${base}/.well-known/openid-configuration`);
  if (!res.ok) throw new AppError("PROVIDER_UNAVAILABLE", `The identity provider's discovery document returned HTTP ${res.status}.`);
  const parsed = discoverySchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new AppError("INVALID_OUTPUT", "The identity provider's discovery document is not valid.");
  const d = parsed.data;
  if (d.issuer.replace(/\/$/, "") !== base) throw new AppError("INVALID_OUTPUT", "The discovery document names a different issuer than the one configured.");
  for (const u of [d.authorization_endpoint, d.token_endpoint, d.jwks_uri]) assertSafeEndpoint(u);
  return d;
}

const b64 = (b: Buffer): string => b.toString("base64url");
export const newPkce = (): { verifier: string; challenge: string } => {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(createHash("sha256").update(verifier).digest()) };
};
export const newState = (): string => b64(randomBytes(24));

export function authorizationUrl(d: Discovery, p: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string; loginHint?: string }): string {
  const u = new URL(d.authorization_endpoint);
  u.search = new URLSearchParams({
    response_type: "code", client_id: p.clientId, redirect_uri: p.redirectUri, scope: "openid email profile", state: p.state, nonce: p.nonce,
    code_challenge: p.challenge, code_challenge_method: "S256", ...(p.loginHint ? { login_hint: p.loginHint } : {}),
  }).toString();
  return u.toString();
}

const tokenSchema = z.object({ id_token: z.string().min(10) });

export async function exchangeCode(d: Discovery, p: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string }): Promise<string> {
  const res = await request(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: `Basic ${Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`).toString("base64")}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier, client_id: p.clientId }).toString(),
  });
  if (!res.ok) throw new AppError("UNAUTHENTICATED", "The identity provider rejected the sign-in.");
  const parsed = tokenSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new AppError("INVALID_OUTPUT", "The identity provider returned an unexpected token response.");
  return parsed.data.id_token;
}

export type Claims = { subject: string; email: string; name: string | null };

/** Verifies signature, issuer, audience, expiry, nonce, and that the provider vouches for the email address. */
export async function verifyIdToken(d: Discovery, idToken: string, expect: { clientId: string; nonce: string }): Promise<Claims> {
  try {
    const { payload } = await jwtVerify(idToken, keysFor(d.jwks_uri), { issuer: d.issuer, audience: expect.clientId, algorithms: ["RS256", "PS256", "ES256"], clockTolerance: 60, requiredClaims: ["sub", "exp", "iat"] });
    if (payload.nonce !== expect.nonce) throw new Error("nonce");
    if (typeof payload.email !== "string" || payload.email_verified !== true) throw new Error("email");
    return { subject: String(payload.sub), email: payload.email.trim().toLowerCase(), name: typeof payload.name === "string" ? payload.name.slice(0, 100) : null };
  } catch {
    throw new AppError("UNAUTHENTICATED", "The identity provider's sign-in could not be verified.");
  }
}
