import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { authSession, memberships, organizations, users, type OrgSettings } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { invalid } from "@/lib/errors";
import { recordAuthEvent } from "./events";
import { audit } from "@/modules/audit/service";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * Organization sign-in policy.
 *  - Session lifetime: absolute limit from sign-in (1 to 24 hours, default 8, the previous fixed value).
 *  - Idle timeout: sign out after this long without activity (off by default; otherwise 15 to 480 minutes).
 *  - Password rules: minimum length (12 to 64), plus fixed rules everywhere: no common passwords, nothing built from the email address,
 *    no single repeated character or simple sequence. A person in several organizations gets the strictest minimum of them.
 * Not implemented: password history/reuse checks and expiry.
 */
export type SecurityPolicy = { sessionHours: number; idleMinutes: number; minPasswordLength: number };
export const DEFAULT_POLICY: SecurityPolicy = { sessionHours: 8, idleMinutes: 0, minPasswordLength: 12 };
export const MAX_SESSION_HOURS = 24;
/** How often activity is recorded for the idle timeout. Idle limits shorter than this would be inaccurate. */
export const ACTIVITY_GRANULARITY_MS = 5 * 60_000;

export const policyOf = (s: OrgSettings): SecurityPolicy => ({ ...DEFAULT_POLICY, ...s.security });

export const policyInput = z.object({
  sessionHours: z.coerce.number().int().min(1).max(MAX_SESSION_HOURS),
  idleMinutes: z.coerce.number().int().refine((n) => n === 0 || (n >= 15 && n <= 480), "Use 0 (off) or 15 to 480 minutes"),
  minPasswordLength: z.coerce.number().int().min(12).max(64),
  reason: z.string().trim().min(3, "Give a reason").max(500),
});

export async function getPolicy(ctx: Ctx): Promise<SecurityPolicy> {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => policyOf((await readSettings(tx, ctx.organizationId)).settings));
}

/** Changing the policy is audited. Tightening the session limits takes effect on each person's next request. */
export async function setPolicy(ctx: Ctx, input: z.infer<typeof policyInput>): Promise<void> {
  authorize(ctx, "settings:manage");
  const { reason, ...next } = input;
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    const before = policyOf(org.settings);
    await tx.update(organizations).set({ settings: { ...org.settings, security: next } }).where(eq(organizations.id, ctx.organizationId));
    await audit(tx, ctx, { action: "security.policy_changed", objectType: "organization", objectId: ctx.organizationId, reason, details: { before, after: next } });
  });
}

/* ───── sessions ───── */

export type SessionState = { createdAt: Date; lastActivityAt: Date; token: string; authSubject?: string };

/** Pure. Returns why a session is no longer allowed under a policy, or null. */
export function sessionExpiry(s: SessionState, p: SecurityPolicy, now = new Date()): "max_age" | "idle" | null {
  if (now.getTime() - s.createdAt.getTime() > p.sessionHours * 3_600_000) return "max_age";
  if (p.idleMinutes > 0 && now.getTime() - s.lastActivityAt.getTime() > p.idleMinutes * 60_000) return "idle";
  return null;
}

/** Records activity (at most once per ACTIVITY_GRANULARITY_MS) or ends the session. Returns the reason if it ended. */
export async function touchSession(s: SessionState, p: SecurityPolicy, now = new Date()): Promise<"max_age" | "idle" | null> {
  const expired = sessionExpiry(s, p, now);
  if (expired) {
    await systemDb().delete(authSession).where(eq(authSession.token, s.token));
    await recordAuthEvent({ kind: expired === "idle" ? "session_ended_idle" : "session_ended_max_age", authSubject: s.authSubject });
    return expired;
  }
  if (now.getTime() - s.lastActivityAt.getTime() >= ACTIVITY_GRANULARITY_MS) await systemDb().update(authSession).set({ updatedAt: now }).where(eq(authSession.token, s.token));
  return null;
}

/* ───── passwords ───── */

const COMMON = new Set(["password", "password1", "password12", "password123", "password1234", "passw0rd", "p@ssw0rd", "qwerty", "qwertyuiop", "qwerty123", "qwertyuiop123", "letmein", "welcome", "welcome1", "welcome123", "admin", "administrator", "iloveyou", "monkey", "dragon", "football", "baseball", "abc123", "123456", "1234567", "12345678", "123456789", "1234567890", "111111", "000000", "changeme", "secret", "trustno1", "sunshine", "princess", "letmein123", "adminadmin", "passwordpassword"]);
const SEQUENCES = ["abcdefghijklmnopqrstuvwxyz", "0123456789", "qwertyuiopasdfghjklzxcvbnm"];

/** Pure. Returns the reasons a password is refused (empty if it is acceptable). */
export function passwordProblems(password: string, opts: { email?: string; minLength?: number } = {}): string[] {
  const out: string[] = [];
  const min = opts.minLength ?? DEFAULT_POLICY.minPasswordLength;
  if (password.length < min) out.push(`Use at least ${min} characters.`);
  if (password.length > 128) out.push("Use at most 128 characters.");
  const lower = password.toLowerCase();
  const squashed = lower.replace(/[^a-z0-9]/g, "");
  if (COMMON.has(lower) || COMMON.has(squashed) || [...COMMON].some((c) => c.length >= 8 && squashed.replace(/\d+$/, "") === c)) out.push("That password is too common.");
  if (new Set(lower).size <= 2) out.push("Do not repeat one or two characters.");
  if (squashed.length >= 8 && SEQUENCES.some((s) => s.includes(squashed) || s.split("").reverse().join("").includes(squashed))) out.push("Do not use a simple sequence.");
  const local = (opts.email ?? "").split("@")[0]?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? "";
  if (local.length >= 4 && squashed.includes(local)) out.push("Do not build the password from your email address.");
  return out;
}

/** The longest minimum among the organizations a person belongs to. */
export async function minLengthForEmail(email: string): Promise<number> {
  const rows = await systemDb().select({ settings: organizations.settings }).from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId)).innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(users.email, email.toLowerCase()), eq(memberships.status, "active")));
  return Math.max(DEFAULT_POLICY.minPasswordLength, ...rows.map((r) => policyOf(r.settings).minPasswordLength));
}

export async function assertPasswordAllowed(password: string, email: string, minLength?: number): Promise<void> {
  const problems = passwordProblems(password, { email, minLength: minLength ?? (await minLengthForEmail(email)) });
  if (problems.length) throw invalid("That password is not allowed.", problems);
}
