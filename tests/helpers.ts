import { and, eq } from "drizzle-orm";
import { database, systemDb } from "@/db/client";
import { memberships, organizations, users, type OrgSettings } from "@/db/schema";
import { AppError, type ErrorCode } from "@/lib/errors";
import { demoEmail, seedDemo } from "@/modules/admin/demo-seed";
import { provisionUser } from "@/modules/auth/accounts";
import type { Ctx, Role } from "@/modules/governance/permissions";
import { expect } from "vitest";

export const PASSWORD = "test-password-123456";

export async function seeded() {
  await database().migrate();
  const { organizationId } = await seedDemo(PASSWORD);
  return { organizationId, as: (role: Role) => ctxFor(organizationId, role) };
}

export async function ctxFor(organizationId: string, role: Role): Promise<Ctx> {
  const [row] = await systemDb().select({ userId: users.id }).from(users).innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(users.email, demoEmail(role)), eq(memberships.organizationId, organizationId)));
  return { organizationId, userId: row!.userId, role, requestId: "test" };
}

export async function otherOrganization(): Promise<Ctx> {
  const settings: OrgSettings = { demo: true, outboundPaused: false, allowSelfApproval: false, dailySendCap: 10, contactFrequencyCapPerWeek: 3, allowedMarkets: ["IN"], senderName: "Other", senderEmail: "o@other.example", senderVerified: true, postalFooter: "Other organisation footer", replyRetentionDays: 90 };
  const [org] = await systemDb().insert(organizations).values({ name: "Other Org", slug: `other-${Math.random().toString(36).slice(2, 8)}`, settings }).returning({ id: organizations.id });
  const { userId } = await provisionUser({ email: `owner-${org!.id.slice(0, 8)}@other.example`, name: "Other Owner", password: PASSWORD });
  await systemDb().insert(memberships).values({ organizationId: org!.id, userId, role: "owner" });
  return { organizationId: org!.id, userId, role: "owner", requestId: "test" };
}

export async function expectCode(promise: Promise<unknown>, code: ErrorCode): Promise<void> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected ${code}`).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
}
