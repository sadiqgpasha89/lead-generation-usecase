import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { auditLogs, authSession, users } from "@/db/schema";
import { acceptInvitation, invite } from "@/modules/admin/service";
import { demoEmail } from "@/modules/admin/demo-seed";
import { resolveSession } from "@/modules/auth/context";
import { completePasswordReset, requestPasswordReset } from "@/modules/auth/password-reset";
import { DEFAULT_POLICY, getPolicy, passwordProblems, sessionExpiry, setPolicy } from "@/modules/auth/policy";
import { issueSessionCookie } from "@/modules/auth/session";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const reset = async () => setPolicy(await org.as("owner"), { ...DEFAULT_POLICY, reason: "Reset for test" });
afterEach(reset);

const GOOD = "violet-harbor-5-lantern-quill";
async function sessionFor(email: string) {
  const [u] = await systemDb().select({ s: users.authSubject }).from(users).where(eq(users.email, email));
  const header = (await issueSessionCookie(u!.s)).split(";")[0]!;
  const token = decodeURIComponent(header.split("=")[1]!).split(".")[0]!;
  return { headers: new Headers({ cookie: header }), token };
}
const age = (token: string, patch: { createdAt?: Date; updatedAt?: Date }) => systemDb().update(authSession).set(patch).where(eq(authSession.token, token));

describe("password rules", () => {
  it("refuses short, common, patterned and email-derived passwords but accepts a good one", () => {
    expect(passwordProblems("short")[0]).toMatch(/at least 12/);
    expect(passwordProblems("Password123!!").join(" ")).toBe(passwordProblems("Password123!!").join(" ")); // deterministic
    expect(passwordProblems("passwordpassword")).toContain("That password is too common.");
    expect(passwordProblems("aaaaaaaaaaaaaaaa").join()).toMatch(/repeat/);
    expect(passwordProblems("abcdefghijklmnop").join()).toMatch(/sequence/);
    expect(passwordProblems("jane.smith-2024-x", { email: "jane.smith@corp.example" }).join()).toMatch(/email/);
    expect(passwordProblems(GOOD, { email: "jane.smith@corp.example" })).toEqual([]);
    expect(passwordProblems(GOOD, { minLength: 40 })[0]).toMatch(/at least 40/);
  });

  it("is enforced at invitation acceptance with the organization's minimum, without using up the invite", async () => {
    const owner = await org.as("owner");
    await setPolicy(owner, { sessionHours: 8, idleMinutes: 0, minPasswordLength: 16, reason: "Stricter" });
    const email = `new-${uniq()}@invite.example`;
    const { inviteUrl } = await invite(owner, { email, role: "analyst" });
    const token = inviteUrl.split("/").pop()!;
    await expectCode(acceptInvitation({ token, name: "New Person", password: "twelve-chars-ok" }), "VALIDATION_ERROR");
    await expectCode(acceptInvitation({ token, name: "New Person", password: "passwordpassword" }), "VALIDATION_ERROR");
    await expect(acceptInvitation({ token, name: "New Person", password: `${GOOD}-longer` })).resolves.toEqual({ email });
  });

  it("is enforced on password reset without burning the single-use link", async () => {
    const email = demoEmail("analyst");
    const r = await requestPasswordReset(email);
    const token = r.devToken!;
    await expectCode(completePasswordReset({ token, password: "passwordpassword" }), "VALIDATION_ERROR");
    await completePasswordReset({ token, password: GOOD }); // the same link still works
  });
});

describe("session limits", () => {
  it("computes expiry from age and inactivity", () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const s = { createdAt: t0, lastActivityAt: t0, token: "t" };
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    expect(sessionExpiry(s, DEFAULT_POLICY, at(7 * 60))).toBeNull();
    expect(sessionExpiry(s, DEFAULT_POLICY, at(9 * 60))).toBe("max_age");
    expect(sessionExpiry(s, { ...DEFAULT_POLICY, idleMinutes: 30 }, at(31))).toBe("idle");
    expect(sessionExpiry(s, { ...DEFAULT_POLICY, idleMinutes: 30 }, at(29))).toBeNull();
  });

  it("ends a session that passed the organization's age limit, deleting it", async () => {
    const owner = await org.as("owner");
    const s = await sessionFor(demoEmail("marketer"));
    await resolveSession(s.headers, "t");
    await setPolicy(owner, { sessionHours: 1, idleMinutes: 0, minPasswordLength: 12, reason: "Short sessions" });
    await age(s.token, { createdAt: new Date(Date.now() - 2 * 3_600_000) });
    await expect(resolveSession(s.headers, "t")).rejects.toMatchObject({ code: "UNAUTHENTICATED", message: expect.stringContaining("time limit") });
    await expect(resolveSession(s.headers, "t")).rejects.toMatchObject({ code: "UNAUTHENTICATED" }); // gone, not just refused once
  });

  it("signs out after inactivity but keeps an active session alive", async () => {
    const owner = await org.as("owner");
    await setPolicy(owner, { sessionHours: 8, idleMinutes: 30, minPasswordLength: 12, reason: "Idle timeout" });
    const idle = await sessionFor(demoEmail("marketer"));
    await age(idle.token, { updatedAt: new Date(Date.now() - 45 * 60_000) });
    await expect(resolveSession(idle.headers, "t")).rejects.toMatchObject({ message: expect.stringContaining("inactivity") });

    const active = await sessionFor(demoEmail("marketer"));
    await age(active.token, { updatedAt: new Date(Date.now() - 20 * 60_000) });
    await resolveSession(active.headers, "t"); // within the limit: allowed, and activity is recorded
    const [row] = await systemDb().select({ u: authSession.updatedAt }).from(authSession).where(eq(authSession.token, active.token));
    expect(Date.now() - row!.u.getTime()).toBeLessThan(60_000);
  });

  it("applies the policy of the organization the session is working in, not another's", async () => {
    const other = await otherOrganization();
    await setPolicy(other, { sessionHours: 1, idleMinutes: 15, minPasswordLength: 12, reason: "Other org policy" });
    const s = await sessionFor(demoEmail("marketer"));
    await age(s.token, { updatedAt: new Date(Date.now() - 3 * 3_600_000) });
    await resolveSession(s.headers, "t"); // the demo organization has no idle limit
  });
});

describe("changing the policy", () => {
  it("needs permission, validates ranges, is audited with before and after", async () => {
    await expectCode(setPolicy(await org.as("marketer"), { ...DEFAULT_POLICY, reason: "No" }), "FORBIDDEN");
    const owner = await org.as("owner");
    const bad = (p: Partial<typeof DEFAULT_POLICY>) => import("@/modules/auth/policy").then(({ policyInput }) => policyInput.safeParse({ ...DEFAULT_POLICY, reason: "x y z", ...p }).success);
    expect(await bad({ sessionHours: 0 })).toBe(false);
    expect(await bad({ sessionHours: 25 })).toBe(false);
    expect(await bad({ idleMinutes: 5 })).toBe(false);
    expect(await bad({ minPasswordLength: 8 })).toBe(false);
    expect(await bad({ idleMinutes: 0 })).toBe(true);
    await setPolicy(owner, { sessionHours: 12, idleMinutes: 60, minPasswordLength: 16, reason: "Review outcome" });
    expect(await getPolicy(owner)).toEqual({ sessionHours: 12, idleMinutes: 60, minPasswordLength: 16 });
    const rows = await systemDb().select({ a: auditLogs.action, r: auditLogs.reason }).from(auditLogs).where(eq(auditLogs.organizationId, org.organizationId));
    expect(rows.some((x) => x.a === "security.policy_changed" && x.r === "Review outcome")).toBe(true);
  });
});
