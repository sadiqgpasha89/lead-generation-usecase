import { and, eq, isNotNull } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { memberships, ssoConnections, ssoDomains, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { emailDomain } from "./domains";

/**
 * Blocks password sign-in for people whose email domain is verified for an organisation that enforces SSO.
 * Active owners of that organisation keep password access as a break-glass path, so a broken identity provider cannot lock everyone out.
 * Kept free of the auth module so the auth configuration can call it without an import cycle.
 */
export async function assertPasswordSignInAllowed(email: string): Promise<void> {
  const domain = emailDomain(email);
  if (!domain) return;
  const db = systemDb();
  const rows = await db.select({ organizationId: ssoDomains.organizationId }).from(ssoDomains)
    .innerJoin(ssoConnections, and(eq(ssoConnections.organizationId, ssoDomains.organizationId), eq(ssoConnections.status, "active"), eq(ssoConnections.enforced, true)))
    .where(and(eq(ssoDomains.domain, domain), isNotNull(ssoDomains.verifiedAt)));
  if (!rows.length) return;
  const orgIds = new Set(rows.map((r) => r.organizationId));
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email.trim().toLowerCase()));
  if (user) {
    const owned = await db.select({ organizationId: memberships.organizationId }).from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.role, "owner"), eq(memberships.status, "active")));
    if (owned.some((m) => orgIds.has(m.organizationId))) return;
  }
  throw new AppError("FORBIDDEN", "Your organization requires single sign-on. Use the SSO option on the sign-in page.");
}
