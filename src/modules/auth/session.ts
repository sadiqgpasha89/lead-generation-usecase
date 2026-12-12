import { makeSignature } from "better-auth/crypto";
import { auth } from "./auth";

/**
 * Creates a Better Auth session for an already-authenticated identity (used after a verified SSO sign-in) and returns the
 * Set-Cookie header value. The cookie format matches what Better Auth itself issues, so resolveSession accepts it.
 */
export async function issueSessionCookie(authSubject: string): Promise<string> {
  const ctx = await auth().$context;
  const session = await ctx.internalAdapter.createSession(authSubject);
  const cookie = ctx.authCookies.sessionToken;
  const value = encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`);
  const a = cookie.attributes;
  const parts = [`${cookie.name}=${value}`, `Path=${a.path ?? "/"}`, "HttpOnly", "SameSite=Lax"];
  if (a.maxAge) parts.push(`Max-Age=${a.maxAge}`);
  if (a.secure || cookie.name.startsWith("__Secure-")) parts.push("Secure");
  return parts.join("; ");
}
