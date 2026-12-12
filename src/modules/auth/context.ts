import { and, asc, eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { memberships, organizations, users, type OrgSettings } from "@/db/schema";
import { isUuid } from "@/db/tenant";
import { AppError } from "@/lib/errors";
import type { Ctx, Role } from "@/modules/governance/permissions";
import { auth } from "./auth";
import { isEnrolled } from "./mfa";
import { policyOf, touchSession } from "./policy";

export const ORG_COOKIE = "kan_org";

export type Session = {
  ctx: Ctx;
  user: { id: string; email: string; name: string };
  organization: { id: string; name: string; settings: OrgSettings; timezone: string };
  organizations: { id: string; name: string; role: Role }[];
  /** Two-factor state. When required and not enrolled, the app only allows enrolment. */
  mfa: { required: boolean; enrolled: boolean; blocked: boolean };
};

/** Resolves identity from the session cookie, and organization from active membership only. */
export async function resolveSession(headers: Headers, requestId: string): Promise<Session> {
  const session = await auth().api.getSession({ headers });
  if (!session) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  const db = systemDb();
  const [user] = await db.select().from(users).where(eq(users.authSubject, session.user.id));
  if (!user || user.status !== "active") throw new AppError("UNAUTHENTICATED", "This account is not active.");
  const rows = await db
    .select({ id: organizations.id, name: organizations.name, settings: organizations.settings, timezone: organizations.defaultTimezone, role: memberships.role })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active"), eq(organizations.status, "active")))
    .orderBy(asc(organizations.name));
  const wanted = /(?:^|;\s*)kan_org=([^;]+)/.exec(headers.get("cookie") ?? "")?.[1];
  const active = (wanted && isUuid(wanted) ? rows.find((r) => r.id === wanted) : undefined) ?? rows[0];
  if (!active) throw new AppError("FORBIDDEN", "You are not an active member of any organization.");
  // Per-organization session limits. The session cookie itself is valid for the longest policy allows.
  const ended = await touchSession({ createdAt: new Date(session.session.createdAt), lastActivityAt: new Date(session.session.updatedAt), token: session.session.token, authSubject: session.user.id }, policyOf(active.settings));
  if (ended) throw new AppError("UNAUTHENTICATED", ended === "idle" ? "You were signed out after a period of inactivity. Sign in again." : "Your session reached its time limit. Sign in again.");
  const enrolled = await isEnrolled(session.user.id);
  const required = Boolean(active.settings.requireMfa);
  return {
    ctx: { organizationId: active.id, userId: user.id, role: active.role, requestId },
    user: { id: user.id, email: user.email, name: user.displayName ?? user.email },
    organization: { id: active.id, name: active.name, settings: active.settings, timezone: active.timezone },
    organizations: rows.map((r) => ({ id: r.id, name: r.name, role: r.role })),
    mfa: { required, enrolled, blocked: required && !enrolled },
  };
}
