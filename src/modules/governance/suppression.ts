import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { contacts, globalSuppressions, outreachMessages, suppressions, users } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, invalid, notFound } from "@/lib/errors";
import { audit, type Actor } from "@/modules/audit/service";
import { authorize, type Ctx } from "./permissions";

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
export const emailHash = (email: string): string => sha256(normalizeEmail(email));

export async function isSuppressed(tx: Tx, organizationId: string, contact: { id: string; businessEmail: string | null }): Promise<boolean> {
  const email = contact.businessEmail ? normalizeEmail(contact.businessEmail) : null;
  const domain = email ? (email.split("@")[1] ?? "") : null;
  const hash = email ? emailHash(email) : null;
  const matches = [eq(suppressions.contactId, contact.id)];
  if (hash && domain) matches.push(eq(suppressions.emailHash, hash), eq(suppressions.domain, domain));
  const [hit] = await tx.select({ id: suppressions.id }).from(suppressions).where(and(eq(suppressions.organizationId, organizationId), or(...matches))).limit(1);
  if (hit) return true;
  if (hash && domain) {
    const [globalHit] = await tx.select({ id: globalSuppressions.id }).from(globalSuppressions)
      .where(or(eq(globalSuppressions.emailHash, hash), eq(globalSuppressions.domain, domain))).limit(1);
    if (globalHit) return true;
  }
  return false;
}

export type SuppressionInput = { contactId?: string; email?: string; domain?: string; reason: string; source: string };

/**
 * Records a suppression and, in the same transaction, withdraws every message not yet handed to a provider.
 * Only a hash of the address is retained so opt-outs survive contact erasure.
 */
export async function suppress(tx: Tx, actor: Actor, input: SuppressionInput): Promise<void> {
  let email = input.email ? normalizeEmail(input.email) : undefined;
  if (input.contactId && !email) {
    const [c] = await tx.select().from(contacts).where(and(eq(contacts.organizationId, actor.organizationId), eq(contacts.id, input.contactId)));
    if (!c) throw notFound("Contact");
    email = c.businessEmail ? normalizeEmail(c.businessEmail) : undefined;
  }
  const domain = input.domain?.trim().toLowerCase();
  if (!email && !domain && !input.contactId) throw invalid("Provide a contact, email address or domain to suppress.");
  await tx.insert(suppressions).values({
    organizationId: actor.organizationId,
    contactId: input.contactId,
    emailHash: email ? emailHash(email) : undefined,
    domain,
    scope: domain ? "domain" : "contact",
    reason: input.reason,
    source: input.source,
    createdBy: actor.userId ?? undefined,
  }).onConflictDoNothing();
  const affected = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.organizationId, actor.organizationId), or(
      input.contactId ? eq(contacts.id, input.contactId) : sql`false`,
      email ? sql`lower(${contacts.businessEmail}) = ${email}` : sql`false`,
      domain ? sql`split_part(lower(${contacts.businessEmail}), '@', 2) = ${domain}` : sql`false`,
    )));
  if (affected.length) {
    await tx.update(outreachMessages)
      .set({ status: "suppressed", failureCode: "SUPPRESSED", failureSafeMessage: "Withdrawn: recipient suppressed.", lastEventAt: new Date() })
      .where(and(eq(outreachMessages.organizationId, actor.organizationId), inArray(outreachMessages.contactId, affected.map((a) => a.id)), inArray(outreachMessages.status, ["queued", "deferred"])));
  }
  await audit(tx, actor, { action: "suppression.added", objectType: "contact", objectId: input.contactId, reason: input.reason, details: { source: input.source, scope: domain ? "domain" : "contact" } });
}

export async function addManualSuppression(ctx: Ctx, input: Omit<SuppressionInput, "source">): Promise<void> {
  authorize(ctx, "suppression:write");
  await withTenant(ctx.organizationId, (tx) => suppress(tx, ctx, { ...input, source: "manual" }));
}

export async function listSuppressions(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ id: suppressions.id, scope: suppressions.scope, domain: suppressions.domain, contactName: contacts.fullName, reason: suppressions.reason, source: suppressions.source, effectiveAt: suppressions.effectiveAt })
      .from(suppressions).leftJoin(contacts, eq(contacts.id, suppressions.contactId))
      .where(eq(suppressions.organizationId, ctx.organizationId)).orderBy(desc(suppressions.effectiveAt)).limit(200));
}

/**
 * Platform-wide suppressions affect every workspace, so a workspace administrator must not be able to write or read
 * them: that would let one tenant block, or learn about, another tenant's recipients. Only owners whose email is in
 * PLATFORM_ADMIN_EMAILS (the platform operator) qualify.
 */
export async function isPlatformOperator(ctx: Ctx): Promise<boolean> {
  const allowed = (env().PLATFORM_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length || ctx.role !== "owner") return false;
  const [row] = await withTenant(ctx.organizationId, (tx) => tx.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId)));
  return Boolean(row && allowed.includes(row.email.toLowerCase()));
}

async function requirePlatformOperator(ctx: Ctx): Promise<void> {
  authorize(ctx, "settings:manage");
  if (!(await isPlatformOperator(ctx))) throw new AppError("FORBIDDEN", "Platform-wide suppressions are managed by the platform operator. Use workspace suppression instead.");
}

export async function addGlobalSuppression(ctx: Ctx, input: { email?: string; domain?: string; reason: string }): Promise<void> {
  await requirePlatformOperator(ctx);
  const email = input.email ? normalizeEmail(input.email) : undefined;
  const domain = input.domain?.trim().toLowerCase();
  if (!email && !domain) throw invalid("Provide an email address or domain for global suppression.");
  await systemDb().insert(globalSuppressions).values({
    emailHash: email ? emailHash(email) : undefined,
    domain,
    scope: domain ? "domain" : "contact",
    reason: input.reason,
    source: "global_manual",
    createdBy: ctx.userId,
  }).onConflictDoNothing();
  await withTenant(ctx.organizationId, async (tx) => {
    const affected = await tx.select({ id: contacts.id }).from(contacts).where(and(
      eq(contacts.organizationId, ctx.organizationId),
      or(
        email ? sql`lower(${contacts.businessEmail}) = ${email}` : sql`false`,
        domain ? sql`split_part(lower(${contacts.businessEmail}), '@', 2) = ${domain}` : sql`false`,
      ),
    ));
    if (affected.length) {
      await tx.update(outreachMessages)
        .set({ status: "suppressed", failureCode: "SUPPRESSED", failureSafeMessage: "Withdrawn: global suppression.", lastEventAt: new Date() })
        .where(and(eq(outreachMessages.organizationId, ctx.organizationId), inArray(outreachMessages.contactId, affected.map((a) => a.id)), inArray(outreachMessages.status, ["queued", "deferred"])));
    }
    await audit(tx, ctx, { action: "suppression.global_added", objectType: "global_suppression", reason: input.reason, details: { scope: domain ? "domain" : "contact" } });
  });
}

/** Count only: entries and their reasons are visible to the platform operator alone. */
export async function countGlobalSuppressions(ctx: Ctx): Promise<number> {
  authorize(ctx, "data:read");
  return systemDb().$count(globalSuppressions);
}

export async function listGlobalSuppressions(ctx: Ctx) {
  await requirePlatformOperator(ctx);
  return systemDb().select({
    id: globalSuppressions.id,
    scope: globalSuppressions.scope,
    domain: globalSuppressions.domain,
    reason: globalSuppressions.reason,
    source: globalSuppressions.source,
    effectiveAt: globalSuppressions.effectiveAt,
  }).from(globalSuppressions).orderBy(desc(globalSuppressions.effectiveAt)).limit(200);
}
