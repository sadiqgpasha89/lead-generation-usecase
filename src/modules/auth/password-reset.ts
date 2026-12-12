import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { authAccount, memberships, passwordResetTokens, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken, sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { invalid } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { revokeSessions } from "./accounts";
import { assertPasswordAllowed } from "./policy";
import { auth } from "./auth";

export const forgotPasswordInput = z.object({ email: z.email().max(200).toLowerCase() });
export const resetPasswordInput = z.object({
  token: z.string().min(16).max(128),
  password: z.string().min(12, "Use at least 12 characters").max(128),
});

/**
 * Generates a single-use, 1-hour password reset token.
 * Always returns `{ accepted: true }` publicly to prevent account enumeration.
 * Exposes `devToken` only in `local` or `test` environments where no transactional email server is connected.
 */
export async function requestPasswordReset(email: string): Promise<{ accepted: true; devToken?: string }> {
  const db = systemDb();
  const normalized = email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(and(eq(users.email, normalized), eq(users.status, "active")));
  if (!user) {
    log.info("password reset requested for unknown or inactive email");
    return { accepted: true };
  }
  const token = randomToken(24);
  const expiresAt = new Date(Date.now() + 60 * 60_000);
  await db.insert(passwordResetTokens).values({ userId: user.id, tokenHash: sha256(token), expiresAt });
  const userOrgs = await db.select({ organizationId: memberships.organizationId }).from(memberships)
    .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active")));
  for (const m of userOrgs) {
    await withTenant(m.organizationId, (tx) => audit(tx, { organizationId: m.organizationId, userId: user.id }, { action: "auth.password_reset_requested", objectType: "user", objectId: user.id }));
  }
  log.info("password reset token issued", { userId: user.id });
  const e = env();
  return e.APP_ENV === "local" || e.APP_ENV === "test" ? { accepted: true, devToken: token } : { accepted: true };
}

export async function verifyResetToken(token: string): Promise<boolean> {
  const [row] = await systemDb().select({ id: passwordResetTokens.id }).from(passwordResetTokens)
    .where(and(eq(passwordResetTokens.tokenHash, sha256(token)), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, new Date())));
  return Boolean(row);
}

export async function completePasswordReset(input: z.infer<typeof resetPasswordInput>): Promise<void> {
  const db = systemDb();
  const hash = sha256(input.token);
  // Check the rules before the single-use link is consumed, so a rejected password does not burn it.
  const [pending] = await db.select({ email: users.email }).from(passwordResetTokens).innerJoin(users, eq(users.id, passwordResetTokens.userId))
    .where(and(eq(passwordResetTokens.tokenHash, hash), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, new Date())));
  if (pending) await assertPasswordAllowed(input.password, pending.email);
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

  const userOrgs = await db.select({ organizationId: memberships.organizationId }).from(memberships)
    .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active")));
  for (const m of userOrgs) {
    await withTenant(m.organizationId, (tx) => audit(tx, { organizationId: m.organizationId, userId: user.id }, { action: "auth.password_reset_completed", objectType: "user", objectId: user.id }));
  }
  log.info("password reset completed and sessions revoked", { userId: user.id });
}
