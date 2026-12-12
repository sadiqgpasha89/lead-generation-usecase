import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { organizations, serviceAccounts } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken, sha256 } from "@/lib/crypto";
import { AppError, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx, type Role } from "@/modules/governance/permissions";

export const KEY_PREFIX = "kge_";
/** Least privilege: a machine identity can never hold an administrative or approving role. */
export const KEY_ROLES = ["analyst", "auditor", "sales_rep", "marketer"] as const;

export const serviceAccountInput = z.object({
  name: z.string().trim().min(2).max(100), role: z.enum(KEY_ROLES).default("analyst"), expiresInDays: z.coerce.number().int().min(1).max(365).default(90),
});

export async function createServiceAccount(ctx: Ctx, input: z.infer<typeof serviceAccountInput>) {
  authorize(ctx, "user:manage");
  const key = `${KEY_PREFIX}${randomToken(32)}`;
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(serviceAccounts).values({
      organizationId: ctx.organizationId, name: input.name, role: input.role, createdBy: ctx.userId, keyPrefix: key.slice(0, 10), keyHash: sha256(key),
      expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
    }).returning({ id: serviceAccounts.id, expiresAt: serviceAccounts.expiresAt });
    await audit(tx, ctx, { action: "service_account.created", objectType: "service_account", objectId: row!.id, details: { role: input.role, name: input.name } });
    return { id: row!.id, key, expiresAt: row!.expiresAt };
  });
}

export async function listServiceAccounts(ctx: Ctx) {
  authorize(ctx, "user:manage");
  return withTenant(ctx.organizationId, (tx) => tx.select({
    id: serviceAccounts.id, name: serviceAccounts.name, role: serviceAccounts.role, keyPrefix: serviceAccounts.keyPrefix, createdAt: serviceAccounts.createdAt,
    expiresAt: serviceAccounts.expiresAt, lastUsedAt: serviceAccounts.lastUsedAt, revokedAt: serviceAccounts.revokedAt,
  }).from(serviceAccounts).where(eq(serviceAccounts.organizationId, ctx.organizationId)).orderBy(desc(serviceAccounts.createdAt)));
}

export async function revokeServiceAccount(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "user:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(serviceAccounts).set({ revokedAt: new Date() })
      .where(and(eq(serviceAccounts.organizationId, ctx.organizationId), eq(serviceAccounts.id, id), isNull(serviceAccounts.revokedAt))).returning({ id: serviceAccounts.id });
    if (!rows.length) throw notFound("Service account");
    await audit(tx, ctx, { action: "service_account.revoked", objectType: "service_account", objectId: id });
  });
}

export type McpPrincipal = { ctx: Ctx; serviceAccountId: string; name: string; demo: boolean };

/** Resolves a bearer key to a tenant-bound context. Every failure is the same generic error. */
export async function authenticateKey(authorization: string | null, requestId: string): Promise<McpPrincipal> {
  const fail = () => new AppError("UNAUTHENTICATED", "A valid API key is required.");
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token?.startsWith(KEY_PREFIX) || token.length > 200) throw fail();
  const db = systemDb();
  const now = new Date();
  const [row] = await db.select({
    id: serviceAccounts.id, name: serviceAccounts.name, role: serviceAccounts.role, organizationId: serviceAccounts.organizationId, createdBy: serviceAccounts.createdBy,
    expiresAt: serviceAccounts.expiresAt, revokedAt: serviceAccounts.revokedAt, lastUsedAt: serviceAccounts.lastUsedAt, status: organizations.status, settings: organizations.settings,
  }).from(serviceAccounts).innerJoin(organizations, eq(organizations.id, serviceAccounts.organizationId)).where(eq(serviceAccounts.keyHash, sha256(token)));
  if (!row || row.revokedAt || row.expiresAt <= now || row.status !== "active" || !row.createdBy) throw fail();
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000)
    await db.update(serviceAccounts).set({ lastUsedAt: now }).where(and(eq(serviceAccounts.id, row.id), or(isNull(serviceAccounts.lastUsedAt), lt(serviceAccounts.lastUsedAt, new Date(now.getTime() - 60_000)))));
  return { ctx: { organizationId: row.organizationId, userId: row.createdBy, role: row.role as Role, requestId }, serviceAccountId: row.id, name: row.name, demo: row.settings.demo };
}
