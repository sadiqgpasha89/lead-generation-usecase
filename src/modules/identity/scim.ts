import { and, asc, count, eq, gt, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { memberships, ROLES, scimTokens, ssoDomains, users } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { randomToken, sha256 } from "@/lib/crypto";
import { AppError, notFound } from "@/lib/errors";
import { provisionUser, revokeSessions } from "@/modules/auth/accounts";
import { audit, type Actor } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { emailDomain } from "./domains";
import { PROVISIONED_ROLES } from "./sso";

/**
 * SCIM 2.0 user provisioning (RFC 7643/7644), users only. Deliberate limits:
 *  - Roles are never set by the identity provider. New members get the token's default role (never owner/admin) and an administrator changes it in the app.
 *  - Owners and administrators cannot be modified or deactivated through SCIM, so a compromised token cannot lock out or demote them.
 *  - DELETE and active=false deactivate the membership and end sessions. Nothing is erased; use the privacy tools for erasure.
 *  - userName (the email) is the login identity and cannot be changed through SCIM. It must belong to a domain this organization has verified.
 *  - Groups, bulk, sort and ETags are not supported and are advertised as such.
 */
export const SCIM_PREFIX = "scim_";
export const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const MAX_PAGE = 100;
const PRIVILEGED = new Set<string>(["owner", "admin"]);

/* ───── token administration ───── */
export const scimTokenInput = z.object({
  name: z.string().trim().min(2).max(100), defaultRole: z.enum(PROVISIONED_ROLES as [string, ...string[]]).default("analyst"), expiresInDays: z.coerce.number().int().min(1).max(365).default(180),
});

export async function createScimToken(ctx: Ctx, input: z.infer<typeof scimTokenInput>) {
  authorize(ctx, "user:manage");
  const token = `${SCIM_PREFIX}${randomToken(32)}`;
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(scimTokens).values({
      organizationId: ctx.organizationId, name: input.name, tokenPrefix: token.slice(0, 10), tokenHash: sha256(token), defaultRole: input.defaultRole as (typeof ROLES)[number],
      createdBy: ctx.userId, expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
    }).returning({ id: scimTokens.id, expiresAt: scimTokens.expiresAt });
    await audit(tx, ctx, { action: "scim.token_created", objectType: "scim_token", objectId: row!.id, details: { name: input.name, defaultRole: input.defaultRole } });
    return { id: row!.id, token, expiresAt: row!.expiresAt };
  });
}

export async function listScimTokens(ctx: Ctx) {
  authorize(ctx, "user:manage");
  return withTenant(ctx.organizationId, (tx) => tx.select({
    id: scimTokens.id, name: scimTokens.name, tokenPrefix: scimTokens.tokenPrefix, defaultRole: scimTokens.defaultRole, createdAt: scimTokens.createdAt, expiresAt: scimTokens.expiresAt, lastUsedAt: scimTokens.lastUsedAt, revokedAt: scimTokens.revokedAt,
  }).from(scimTokens).where(eq(scimTokens.organizationId, ctx.organizationId)).orderBy(asc(scimTokens.createdAt)));
}

export async function revokeScimToken(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "user:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(scimTokens).set({ revokedAt: new Date() }).where(and(eq(scimTokens.organizationId, ctx.organizationId), eq(scimTokens.id, id), isNull(scimTokens.revokedAt))).returning({ id: scimTokens.id });
    if (!rows.length) throw notFound("SCIM token");
    await audit(tx, ctx, { action: "scim.token_revoked", objectType: "scim_token", objectId: id });
  });
}

export type ScimPrincipal = { organizationId: string; tokenId: string; defaultRole: (typeof ROLES)[number] };

export async function authenticateScim(authorization: string | null): Promise<ScimPrincipal> {
  const fail = () => new AppError("UNAUTHENTICATED", "A valid SCIM token is required.");
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token?.startsWith(SCIM_PREFIX) || token.length > 200) throw fail();
  const now = new Date();
  const [row] = await systemDb().select().from(scimTokens).where(and(eq(scimTokens.tokenHash, sha256(token)), isNull(scimTokens.revokedAt), gt(scimTokens.expiresAt, now)));
  if (!row) throw fail();
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) await systemDb().update(scimTokens).set({ lastUsedAt: now }).where(eq(scimTokens.id, row.id));
  return { organizationId: row.organizationId, tokenId: row.id, defaultRole: row.defaultRole };
}

/* ───── resources ───── */
export class ScimError extends Error {
  constructor(readonly status: number, readonly scimType: string | undefined, message: string) { super(message); }
}

type Row = { userId: string; email: string; name: string | null; role: string; status: string; externalId: string | null };
const rowSelect = { userId: users.id, email: users.email, name: users.displayName, role: memberships.role, status: memberships.status, externalId: memberships.externalId };

export const toResource = (r: Row) => ({
  schemas: [USER_SCHEMA], id: r.userId, ...(r.externalId ? { externalId: r.externalId } : {}), userName: r.email, displayName: r.name ?? r.email, name: { formatted: r.name ?? r.email },
  emails: [{ value: r.email, type: "work", primary: true }], active: r.status === "active", meta: { resourceType: "User" },
});

const principalActor = (p: ScimPrincipal): Actor => ({ organizationId: p.organizationId, actorType: "provider" });
const asBool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : typeof v === "string" && /^(true|false)$/i.test(v) ? v.toLowerCase() === "true" : undefined);

async function memberRow(tx: Tx, org: string, userId: string): Promise<Row> {
  const [row] = await tx.select(rowSelect).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.organizationId, org), eq(memberships.userId, userId)));
  if (!row) throw new ScimError(404, undefined, "User not found.");
  return row;
}

const FILTER = /^\s*(userName|externalId)\s+eq\s+"([^"]{1,320})"\s*$/i;

export async function listUsers(p: ScimPrincipal, query: { filter?: string; startIndex?: number; count?: number }) {
  const start = Math.max(1, Math.floor(query.startIndex ?? 1));
  const take = Math.min(MAX_PAGE, Math.max(0, Math.floor(query.count ?? MAX_PAGE)));
  const m = query.filter ? FILTER.exec(query.filter) : null;
  if (query.filter && !m) throw new ScimError(400, "invalidFilter", 'Only filters of the form userName eq "value" or externalId eq "value" are supported.');
  return withTenant(p.organizationId, async (tx) => {
    const where = and(eq(memberships.organizationId, p.organizationId), m ? (m[1]!.toLowerCase() === "username" ? eq(users.email, m[2]!.toLowerCase()) : eq(memberships.externalId, m[2]!)) : undefined);
    const [total] = await tx.select({ n: count() }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(where);
    const rows = take ? await tx.select(rowSelect).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(where).orderBy(asc(users.email)).limit(take).offset(start - 1) : [];
    return { schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: total?.n ?? 0, startIndex: start, itemsPerPage: rows.length, Resources: rows.map(toResource) };
  });
}

export const getUser = (p: ScimPrincipal, userId: string) => withTenant(p.organizationId, async (tx) => toResource(await memberRow(tx, p.organizationId, userId)));

const createBody = z.object({
  userName: z.string().trim().max(320), externalId: z.string().trim().min(1).max(200).optional(), displayName: z.string().trim().max(100).optional(), active: z.union([z.boolean(), z.string()]).optional(),
  name: z.object({ formatted: z.string().max(100).optional(), givenName: z.string().max(100).optional(), familyName: z.string().max(100).optional() }).optional(),
}).loose();

const nameOf = (b: z.infer<typeof createBody>): string | null => (b.displayName || b.name?.formatted || [b.name?.givenName, b.name?.familyName].filter(Boolean).join(" ") || "").trim().slice(0, 100) || null;

async function requireVerifiedDomain(org: string, email: string): Promise<void> {
  const domain = emailDomain(email);
  const [row] = domain ? await systemDb().select({ id: ssoDomains.id }).from(ssoDomains).where(and(eq(ssoDomains.organizationId, org), eq(ssoDomains.domain, domain), isNotNull(ssoDomains.verifiedAt))) : [];
  if (!row) throw new ScimError(400, "invalidValue", "userName must be an email address on a domain this organization has verified.");
}

export async function createUser(p: ScimPrincipal, raw: unknown) {
  const parsed = createBody.safeParse(raw);
  const email = parsed.success ? parsed.data.userName.toLowerCase() : "";
  if (!parsed.success || !z.email().safeParse(email).success) throw new ScimError(400, "invalidValue", "userName must be an email address.");
  const body = parsed.data;
  await requireVerifiedDomain(p.organizationId, email);
  const active = asBool(body.active) ?? true;
  const created = await provisionUser({ email, name: nameOf(body) ?? email, password: randomToken(32) });
  return withTenant(p.organizationId, async (tx) => {
    const [existing] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, p.organizationId), eq(memberships.userId, created.userId)));
    if (existing) throw new ScimError(409, "uniqueness", "A user with this userName already exists.");
    if (body.externalId) {
      const [dupe] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, p.organizationId), eq(memberships.externalId, body.externalId)));
      if (dupe) throw new ScimError(409, "uniqueness", "A user with this externalId already exists.");
    }
    await tx.insert(memberships).values({ organizationId: p.organizationId, userId: created.userId, role: p.defaultRole, status: active ? "active" : "inactive", provisionedVia: "scim", externalId: body.externalId ?? null });
    await audit(tx, principalActor(p), { action: "scim.user_provisioned", objectType: "user", objectId: created.userId, details: { role: p.defaultRole, active, tokenId: p.tokenId } });
    return toResource(await memberRow(tx, p.organizationId, created.userId));
  });
}

type Change = { active?: boolean; displayName?: string; externalId?: string };

/** Reads the subset of attributes this connector manages. Everything else is ignored, because identity providers send many attributes. */
export function changesFromPut(raw: unknown, currentEmail: string): Change {
  const parsed = createBody.safeParse(raw);
  if (!parsed.success) throw new ScimError(400, "invalidSyntax", "The request body is not a valid SCIM user.");
  if (parsed.data.userName.toLowerCase() !== currentEmail) throw new ScimError(400, "mutability", "userName cannot be changed through SCIM.");
  return { active: asBool(parsed.data.active), displayName: nameOf(parsed.data) ?? undefined, externalId: parsed.data.externalId };
}

const patchBody = z.object({ Operations: z.array(z.object({ op: z.string(), path: z.string().max(200).optional(), value: z.unknown().optional() })).min(1).max(50) });

export function changesFromPatch(raw: unknown, currentEmail: string): Change {
  const parsed = patchBody.safeParse(raw);
  if (!parsed.success) throw new ScimError(400, "invalidSyntax", "The request body is not a valid SCIM PatchOp.");
  const change: Change = {};
  const apply = (key: string, value: unknown) => {
    switch (key.toLowerCase()) {
      case "active": { const b = asBool(value); if (b === undefined) throw new ScimError(400, "invalidValue", "active must be true or false."); change.active = b; break; }
      case "displayname": case "name.formatted": if (typeof value === "string") change.displayName = value.trim().slice(0, 100); break;
      case "externalid": if (typeof value === "string" && value.trim()) change.externalId = value.trim().slice(0, 200); break;
      case "username": if (typeof value === "string" && value.toLowerCase() !== currentEmail) throw new ScimError(400, "mutability", "userName cannot be changed through SCIM."); break;
      default: break; // unsupported attributes are ignored
    }
  };
  for (const op of parsed.data.Operations) {
    const kind = op.op.toLowerCase();
    if (kind === "remove") { if (op.path?.toLowerCase() === "active") change.active = false; continue; }
    if (kind !== "add" && kind !== "replace") throw new ScimError(400, "invalidSyntax", `Unsupported operation "${op.op}".`);
    if (op.path) apply(op.path, op.value);
    else if (op.value && typeof op.value === "object") for (const [k, v] of Object.entries(op.value as Record<string, unknown>)) { if (k === "name" && v && typeof v === "object") apply("name.formatted", (v as Record<string, unknown>).formatted); else apply(k, v); }
  }
  return change;
}

export async function updateUser(p: ScimPrincipal, userId: string, build: (currentEmail: string) => Change) {
  const result = await withTenant(p.organizationId, async (tx) => {
    const row = await memberRow(tx, p.organizationId, userId);
    const change = build(row.email);
    if (PRIVILEGED.has(row.role)) throw new ScimError(403, undefined, "Owners and administrators are managed inside the application, not through SCIM.");
    if (change.externalId && change.externalId !== row.externalId) {
      const [dupe] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, p.organizationId), eq(memberships.externalId, change.externalId), ne(memberships.userId, userId)));
      if (dupe) throw new ScimError(409, "uniqueness", "Another user already has this externalId.");
    }
    await tx.update(memberships).set({ ...(change.active === undefined ? {} : { status: change.active ? "active" : "inactive" }), ...(change.externalId ? { externalId: change.externalId } : {}) })
      .where(and(eq(memberships.organizationId, p.organizationId), eq(memberships.userId, userId)));
    // A name belongs to the person, not the organisation: only change it when this is their only organisation.
    let nameChanged = false;
    if (change.displayName && change.displayName !== row.name) {
      const [others] = await tx.select({ n: sql<number>`count(*)::int` }).from(memberships).where(and(eq(memberships.userId, userId), ne(memberships.organizationId, p.organizationId)));
      nameChanged = !others?.n;
    }
    const deactivated = change.active === false && row.status === "active";
    await audit(tx, principalActor(p), { action: deactivated ? "scim.user_deactivated" : "scim.user_updated", objectType: "user", objectId: userId, details: { active: change.active, nameChanged, tokenId: p.tokenId } });
    return { deactivated, rename: nameChanged ? change.displayName! : null, resource: toResource({ ...(await memberRow(tx, p.organizationId, userId)), name: nameChanged ? change.displayName! : row.name }) };
  });
  // The users table is global, so the rename happens after the tenant transaction rather than inside it.
  if (result.rename) await systemDb().update(users).set({ displayName: result.rename }).where(eq(users.id, userId));
  if (result.deactivated) await revokeSessions(userId);
  return result.resource;
}

export const deactivateUser = (p: ScimPrincipal, userId: string) => updateUser(p, userId, () => ({ active: false }));

