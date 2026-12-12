import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { auditLogs, authTwoFactor, authUser, users } from "@/db/schema";
import { demoEmail } from "@/modules/admin/demo-seed";
import { listMembers } from "@/modules/admin/service";
import { auth } from "@/modules/auth/auth";
import { resolveSession } from "@/modules/auth/context";
import { resetMfa, setMfaPolicy } from "@/modules/auth/mfa";
import { issueSessionCookie } from "@/modules/auth/session";
import { handleApi } from "@/server/api";
import { expectCode, otherOrganization, PASSWORD, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), which is what authenticator apps use. */
function totp(secretBase32: string, at = Date.now()): string {
  let bits = "";
  for (const c of secretBase32.toUpperCase().replace(/=+$/, "")) bits += B32.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

async function subject(email: string): Promise<string> {
  const [u] = await systemDb().select({ s: users.authSubject }).from(users).where(eq(users.email, email));
  return u!.s;
}
async function cookieFor(email: string): Promise<Headers> {
  return new Headers({ cookie: (await issueSessionCookie(await subject(email))).split(";")[0]! });
}
async function begin(headers: Headers): Promise<{ totpURI: string; backupCodes: string[] }> {
  const r = await auth().api.enableTwoFactor({ body: { password: PASSWORD, method: "totp" }, headers });
  if (r.method !== "totp") throw new Error("expected a TOTP enrolment");
  return r;
}
async function enrol(email: string): Promise<{ secret: string; backupCodes: string[] }> {
  const headers = await cookieFor(email);
  const r = await begin(headers);
  const secret = new URL(r.totpURI).searchParams.get("secret")!;
  await auth().api.verifyTOTP({ body: { code: totp(secret) }, headers });
  return { secret, backupCodes: r.backupCodes };
}
async function clear(email: string): Promise<void> {
  const s = await subject(email);
  await systemDb().delete(authTwoFactor).where(eq(authTwoFactor.userId, s));
  await systemDb().update(authUser).set({ twoFactorEnabled: false }).where(eq(authUser.id, s));
}
const enrolledFlag = async (email: string) => (await systemDb().select({ on: authUser.twoFactorEnabled }).from(authUser).where(eq(authUser.id, await subject(email))))[0]!.on;

afterAll(async () => {
  for (const r of ["owner", "marketer"] as const) await clear(demoEmail(r)).catch(() => undefined);
});

describe("two-factor enrolment and sign-in", () => {
  it("is off until the code is confirmed, then sign-in asks for a second step", async () => {
    const email = demoEmail("marketer");
    const headers = await cookieFor(email);
    const r = await begin(headers);
    expect(r.totpURI).toContain("otpauth://totp/");
    expect(r.backupCodes.length).toBeGreaterThan(5);
    expect(await enrolledFlag(email)).toBeFalsy(); // not on until a code proves the app works
    await expect(auth().api.verifyTOTP({ body: { code: "000000" }, headers })).rejects.toBeTruthy();
    await auth().api.verifyTOTP({ body: { code: totp(new URL(r.totpURI).searchParams.get("secret")!) }, headers });
    expect(await enrolledFlag(email)).toBe(true);
    const signIn = await auth().api.signInEmail({ body: { email, password: PASSWORD } });
    expect(signIn).toMatchObject({ twoFactorRedirect: true });
    // secrets and backup codes are not stored in plain text
    const [row] = await systemDb().select().from(authTwoFactor).where(eq(authTwoFactor.userId, await subject(email)));
    expect(r.backupCodes.some((c) => row!.backupCodes.includes(c))).toBe(false);
    await clear(email);
  });

  it("refuses to enable without the current password", async () => {
    const headers = await cookieFor(demoEmail("marketer"));
    await expect(auth().api.enableTwoFactor({ body: { password: "wrong-password-123" }, headers })).rejects.toBeTruthy();
  });
});

describe("organization policy", () => {
  it("cannot be required by an administrator who has not enrolled", async () => {
    await expectCode(setMfaPolicy(await org.as("owner"), { required: true, reason: "Policy" }), "CONFLICT");
  });

  it("blocks unenrolled members from the API, lets enrolled ones through, and is audited", async () => {
    const owner = await org.as("owner");
    await enrol(demoEmail("owner"));
    await setMfaPolicy(owner, { required: true, reason: "Company policy" });
    await expectCode(setMfaPolicy(owner, { required: true, reason: "Again" }), "CONFLICT");

    const blocked = await resolveSession(await cookieFor(demoEmail("marketer")), "t");
    expect(blocked.mfa).toEqual({ required: true, enrolled: false, blocked: true });
    const denied = await handleApi(new Request("http://localhost:3000/api/v1/accounts", { headers: await cookieFor(demoEmail("marketer")) }), ["accounts"]);
    expect(denied.status).toBe(403);
    expect(JSON.stringify(await denied.json())).toContain("two-factor");

    const ok = await resolveSession(await cookieFor(demoEmail("owner")), "t");
    expect(ok.mfa.blocked).toBe(false);
    const allowed = await handleApi(new Request("http://localhost:3000/api/v1/accounts", { headers: await cookieFor(demoEmail("owner")) }), ["accounts"]);
    expect(allowed.status).toBe(200);

    await setMfaPolicy(owner, { required: false, reason: "Rollback" });
    expect((await resolveSession(await cookieFor(demoEmail("marketer")), "t")).mfa.blocked).toBe(false);
    const actions = (await systemDb().select({ a: auditLogs.action }).from(auditLogs).where(eq(auditLogs.organizationId, org.organizationId))).map((x) => x.a);
    expect(actions).toEqual(expect.arrayContaining(["mfa.required", "mfa.optional"]));
    await clear(demoEmail("owner"));
  });

  it("does not affect another organization", async () => {
    const other = await otherOrganization();
    expect((await resolveSession(await cookieFor((await systemDb().select({ e: users.email }).from(users).where(eq(users.id, other.userId)))[0]!.e), "t")).mfa.required).toBe(false);
  });
});

describe("administrator reset", () => {
  it("removes the second factor, signs the member out and is audited", async () => {
    const email = demoEmail("marketer");
    await enrol(email);
    const owner = await org.as("owner");
    const marketer = await org.as("marketer");
    const list = await listMembers(owner);
    expect(list.members.find((m) => m.userId === marketer.userId)?.mfaEnrolled).toBe(true);
    const headers = await cookieFor(email);
    await resetMfa(owner, marketer.userId, { reason: "Lost phone" });
    expect(await enrolledFlag(email)).toBe(false);
    await expect(resolveSession(headers, "t")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    const rows = await systemDb().select({ a: auditLogs.action }).from(auditLogs).where(eq(auditLogs.organizationId, org.organizationId));
    expect(rows.map((r) => r.a)).toContain("mfa.reset");
  });

  it("is restricted: not for yourself, not for owners by non-owners, not across organizations, and needs permission", async () => {
    const owner = await org.as("owner");
    const admin = { ...(await org.as("analyst")), role: "admin" as const }; // no demo admin user; borrow another member's id
    const marketer = await org.as("marketer");
    await expectCode(resetMfa(owner, owner.userId, { reason: "Self" }), "FORBIDDEN");
    await expectCode(resetMfa(admin, owner.userId, { reason: "Not allowed" }), "FORBIDDEN");
    await expectCode(resetMfa(marketer, owner.userId, { reason: "No permission" }), "FORBIDDEN");
    const other = await otherOrganization();
    await expectCode(resetMfa(other, marketer.userId, { reason: "Other org" }), "NOT_FOUND");
  });
});
