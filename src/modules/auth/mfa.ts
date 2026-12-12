import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { authTwoFactor, authUser, memberships, organizations, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AppError, conflict, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { revokeSessions } from "./accounts";

/**
 * Two-factor authentication (TOTP and one-time backup codes) is provided by Better Auth's twoFactor plugin; secrets and
 * backup codes are stored encrypted. This module adds the organisation policy and administrator recovery.
 * The requirement is "the member has enrolled". A sign-in through single sign-on is not counted as a second factor here,
 * because that depends on how the identity provider is configured, which this app cannot see.
 */
export async function isEnrolled(authSubject: string): Promise<boolean> {
  const [row] = await systemDb().select({ on: authUser.twoFactorEnabled }).from(authUser).where(eq(authUser.id, authSubject));
  return Boolean(row?.on);
}

export const policyInput = z.object({ required: z.boolean(), reason: z.string().trim().min(3, "Give a reason").max(500) });

/** Requiring MFA is refused for an administrator who has not enrolled, so the change cannot lock out the person making it. */
export async function setMfaPolicy(ctx: Ctx, input: z.infer<typeof policyInput>): Promise<void> {
  authorize(ctx, "settings:manage");
  const [me] = await systemDb().select({ subject: users.authSubject }).from(users).where(eq(users.id, ctx.userId));
  if (input.required && !(me && (await isEnrolled(me.subject)))) throw conflict("Turn on two-factor authentication for your own account before requiring it for everyone.");
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    if (Boolean(org.settings.requireMfa) === input.required) throw conflict(input.required ? "Two-factor authentication is already required." : "Two-factor authentication is already optional.");
    await tx.update(organizations).set({ settings: { ...org.settings, requireMfa: input.required } }).where(eq(organizations.id, ctx.organizationId));
    await audit(tx, ctx, { action: input.required ? "mfa.required" : "mfa.optional", objectType: "organization", objectId: ctx.organizationId, reason: input.reason });
  });
}

export const resetInput = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) });

/**
 * Removes a member's second factor (lost device and no backup codes). The member is signed out everywhere and must enrol again.
 * Owners can only be reset by an owner. The member's second factor applies to every organisation they belong to, so only
 * members of this organisation can be reset from here.
 */
export async function resetMfa(ctx: Ctx, userId: string, input: z.infer<typeof resetInput>): Promise<void> {
  authorize(ctx, "user:manage");
  if (userId === ctx.userId) throw new AppError("FORBIDDEN", "Use the security page to change your own two-factor settings.");
  const [member] = await systemDb().select({ role: memberships.role, subject: users.authSubject }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, ctx.organizationId), eq(memberships.userId, userId)));
  if (!member) throw notFound("Member");
  if (member.role === "owner" && ctx.role !== "owner") throw new AppError("FORBIDDEN", "Only an owner can reset an owner's two-factor authentication.");
  await systemDb().transaction(async (db) => {
    await db.delete(authTwoFactor).where(eq(authTwoFactor.userId, member.subject));
    await db.update(authUser).set({ twoFactorEnabled: false }).where(eq(authUser.id, member.subject));
  });
  await withTenant(ctx.organizationId, (tx) => audit(tx, ctx, { action: "mfa.reset", objectType: "user", objectId: userId, reason: input.reason }));
  await revokeSessions(userId);
}

/** MFA status for members of the organisation, for the members list. */
export async function memberMfa(userIds: string[]): Promise<Map<string, boolean>> {
  if (!userIds.length) return new Map();
  const rows = await systemDb().select({ id: users.id, on: authUser.twoFactorEnabled }).from(users).innerJoin(authUser, eq(authUser.id, users.authSubject)).where(inArray(users.id, userIds));
  return new Map(rows.map((r) => [r.id, Boolean(r.on)]));
}
