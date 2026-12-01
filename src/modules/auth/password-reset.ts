import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { authAccount, memberships, passwordResetTokens, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken, sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { revokeSessions } from "./accounts";
import { auth } from "./auth";

export const forgotPasswordInput = z.object({ email: z.email().max(200).toLowerCase() });
export const resetPasswordInput = z.object({
  token: z.string().min(16).max(128),
  password: z.string().min(12, "Use at least 12 characters").max(128),
});

/** Creates a one-hour, single-use token and voids any earlier unused token for the same user. */
async function issueResetToken(userId: string): Promise<string> {
  const db = systemDb();
  const token = randomToken(24);
  await db.update(passwordResetTokens).set({ usedAt: new Date() }).where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
  await db.insert(passwordResetTokens).values({ userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 60 * 60_000) });
  return token;
}

const resetUrl = (token: string): string => `${env().APP_URL}/reset-password/${encodeURIComponent(token)}`;

/**
 * Public request. The response never depends on whether the account exists and never contains a token: returning
 * the token would let anyone take over any account. No transactional email is configured, so in local/test the link
 * is printed to the server console only; elsewhere an administrator issues the link (see adminIssuePasswordReset).
 */
export async function requestPasswordReset(email: string): Promise<{ accepted: true }> {
  const normalized = email.trim().toLowerCase();
  const [user] = await systemDb().select().from(users).where(and(eq(users.email, normalized), eq(users.status, "active")));
  if (!user) {
    log.info("password reset requested for unknown or inactive email");
    return { accepted: true };
  }
  const token = await issueResetToken(user.id);
  const userOrgs = await systemDb().select({ organizationId: memberships.organizationId }).from(memberships)
    .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active")));
  for (const m of userOrgs) {
    await withTenant(m.organizationId, (tx) => audit(tx, { organizationId: m.organizationId, userId: user.id }, { action: "auth.password_reset_requested", objectType: "user", objectId: user.id }));
  }
  log.info("password reset token issued", { userId: user.id });
  const e = env();
  if (e.APP_ENV === "local" || e.APP_ENV === "test") process.stdout.write(`[dev] Password reset link for ${normalized}: ${resetUrl(token)}\n`);
  return { accepted: true };
}

/** Administrator-mediated reset for deployments without transactional email. The link is returned once and never stored. */
export async function adminIssuePasswordReset(ctx: Ctx, userId: string): Promise<{ resetUrl: string; expiresInMinutes: number }> {
  authorize(ctx, "user:manage");
  const target = await withTenant(ctx.organizationId, async (tx) => {
    const [m] = await tx.select({ role: memberships.role, status: memberships.status }).from(memberships)
      .where(and(eq(memberships.organizationId, ctx.organizationId), eq(memberships.userId, userId)));
    if (!m || m.status !== "active") throw notFound("Member");
    if (m.role === "owner" && ctx.role !== "owner") throw new AppError("FORBIDDEN", "Only an owner can reset an owner's password.");
    await audit(tx, ctx, { action: "auth.password_reset_issued_by_admin", objectType: "user", objectId: userId });
    return m;
  });
  void target;
  return { resetUrl: resetUrl(await issueResetToken(userId)), expiresInMinutes: 60 };
}

export async function verifyResetToken(token: string): Promise<boolean> {
  const [row] = await systemDb().select({ id: passwordResetTokens.id }).from(passwordResetTokens)
    .where(and(eq(passwordResetTokens.tokenHash, sha256(token)), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, new Date())));
  return Boolean(row);
}

export async function completePasswordReset(input: z.infer<typeof resetPasswordInput>): Promise<void> {
  const db = systemDb();
  const hash = sha256(input.token);
  const [claimed] = await db.update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.tokenHash, hash), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, new Date())))
    .returning({ id: passwordResetTokens.id, userId: passwordResetTokens.userId });
  if (!claimed) throw invalid("Password reset link is invalid or has expired.");

  const [user] = await db.select().from(users).where(eq(users.id, claimed.userId));
  if (!user) throw invalid("Account no longer exists.");
  const context = await auth().$context;
  const passwordHash = await context.password.hash(input.password);
  await db.update(authAccount).set({ password: passwordHash })
    .where(and(eq(authAccount.userId, user.authSubject), eq(authAccount.providerId, "credential")));
  await revokeSessions(user.id);
  // Any other outstanding link for this user is void as soon as one is used.
  await db.update(passwordResetTokens).set({ usedAt: new Date() }).where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt)));

  const userOrgs = await db.select({ organizationId: memberships.organizationId }).from(memberships)
    .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active")));
  for (const m of userOrgs) {
    await withTenant(m.organizationId, (tx) => audit(tx, { organizationId: m.organizationId, userId: user.id }, { action: "auth.password_reset_completed", objectType: "user", objectId: user.id }));
  }
  log.info("password reset completed and sessions revoked", { userId: user.id });
}
