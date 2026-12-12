import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  accountContacts, accounts, audienceMembers, campaigns, contacts, contactSources, eligibilityRecords, outreachMessages, replies, suppressions, verificationEnum,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { conflict, invalid, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { contactReasons, isPersonalEmail } from "@/modules/governance/eligibility";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { emailHash, isSuppressed, normalizeEmail } from "@/modules/governance/suppression";
import { scoreAccount } from "@/modules/scoring/service";

export const maskEmail = (email: string | null): string | null => (email ? `${email[0]}•••@${email.split("@")[1]}` : null);

export const contactInput = z.object({
  accountId: z.uuid(),
  fullName: z.string().trim().min(2).max(120),
  businessEmail: z.email().max(200).optional(),
  jobTitle: z.string().trim().max(120).optional(),
  seniority: z.string().trim().max(60).optional(),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
  sourceNote: z.string().trim().min(5, "Describe where this contact came from").max(300),
});

export type ContactRecord = Omit<z.infer<typeof contactInput>, "accountId" | "sourceNote"> & { verification: (typeof verificationEnum.enumValues)[number]; confidence: number };

export async function upsertContact(tx: Tx, organizationId: string, accountId: string, record: ContactRecord, source: { provider: string; externalRecordId?: string; usageNote: string }) {
  const email = record.businessEmail ? normalizeEmail(record.businessEmail) : null;
  if (email && isPersonalEmail(email)) throw invalid("Personal email addresses are not collected.");
  const [account] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
  if (!account) throw notFound("Account");
  const [existing] = email
    ? await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.organizationId, organizationId), eq(contacts.businessEmail, email), isNull(contacts.deletedAt)))
    : [];
  let id = existing?.id;
  const created = !id;
  if (!id) {
    const [row] = await tx.insert(contacts).values({
      organizationId, fullName: record.fullName, firstName: record.fullName.split(/\s+/)[0], businessEmail: email, jobTitle: record.jobTitle,
      seniority: record.seniority, countryCode: record.countryCode, verificationStatus: record.verification, confidence: record.confidence,
      lastVerifiedAt: record.verification === "verified" ? new Date() : null,
    }).returning({ id: contacts.id });
    id = row!.id;
  }
  await tx.insert(accountContacts).values({ organizationId, accountId, contactId: id }).onConflictDoNothing();
  await tx.insert(contactSources).values({ organizationId, contactId: id, ...source }).onConflictDoNothing();
  return { id, created };
}

export async function createContact(ctx: Ctx, input: z.infer<typeof contactInput>): Promise<{ id: string }> {
  authorize(ctx, "contact:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const { accountId, sourceNote, ...record } = input;
    const result = await upsertContact(tx, ctx.organizationId, accountId, { ...record, verification: "unverified", confidence: 0.4 }, { provider: "manual", usageNote: sourceNote });
    if (!result.created) throw conflict("A contact with this email already exists.");
    await scoreAccount(tx, ctx.organizationId, accountId);
    await audit(tx, ctx, { action: "contact.created", objectType: "contact", objectId: result.id });
    return { id: result.id };
  });
}

export const contactQuery = z.object({ q: z.string().trim().max(100).optional(), verification: z.enum(verificationEnum.enumValues).optional(), page: z.coerce.number().int().min(1).max(1000).default(1) });

export async function listContacts(ctx: Ctx, query: z.infer<typeof contactQuery>) {
  authorize(ctx, "data:read");
  const pii = can(ctx.role, "contact:read_pii");
  const size = 25;
  return withTenant(ctx.organizationId, async (tx) => {
    const where: SQL[] = [eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)];
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, "\\$&")}%`;
      where.push(or(ilike(contacts.fullName, like), ilike(contacts.jobTitle, like))!);
    }
    if (query.verification) where.push(eq(contacts.verificationStatus, query.verification));
    const rows = await tx.select({
      id: contacts.id, name: contacts.fullName, email: contacts.businessEmail, jobTitle: contacts.jobTitle, countryCode: contacts.countryCode,
      verification: contacts.verificationStatus, confidence: contacts.confidence, lastVerifiedAt: contacts.lastVerifiedAt,
      accountName: accounts.legalName, accountId: accounts.id,
      suppressed: sql<boolean>`exists (select 1 from suppression_entries s where s.contact_id = ${contacts}.id)`,
    }).from(contacts)
      .leftJoin(accountContacts, and(eq(accountContacts.contactId, contacts.id), eq(accountContacts.relationshipType, "employee")))
      .leftJoin(accounts, eq(accounts.id, accountContacts.accountId))
      .where(and(...where)).orderBy(asc(contacts.fullName), asc(contacts.id)).limit(size + 1).offset((query.page - 1) * size);
    return {
      rows: rows.slice(0, size).map((r) => ({ ...r, email: pii ? r.email : maskEmail(r.email), name: pii ? r.name : `${r.name.split(" ")[0]} •••` })),
      hasMore: rows.length > size,
    };
  });
}

export async function getContact(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  const pii = can(ctx.role, "contact:read_pii");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [contact] = await tx.select().from(contacts).where(and(eq(contacts.organizationId, org), eq(contacts.id, id), isNull(contacts.deletedAt)));
    if (!contact) throw notFound("Contact");
    const links = await tx.select({ id: accounts.id, name: accounts.legalName, status: accounts.status }).from(accountContacts).innerJoin(accounts, eq(accounts.id, accountContacts.accountId))
      .where(and(eq(accountContacts.organizationId, org), eq(accountContacts.contactId, id)));
    const sources = await tx.select().from(contactSources).where(and(eq(contactSources.organizationId, org), eq(contactSources.contactId, id))).orderBy(desc(contactSources.retrievedAt));
    const basis = await tx.select().from(eligibilityRecords).where(and(eq(eligibilityRecords.organizationId, org), eq(eligibilityRecords.contactId, id)));
    const suppressed = await isSuppressed(tx, org, contact);
    const history = await tx.select({ id: outreachMessages.id, status: outreachMessages.status, subject: outreachMessages.subject, sentAt: outreachMessages.sentAt, campaignName: campaigns.name, step: outreachMessages.stepNumber })
      .from(outreachMessages).innerJoin(campaigns, eq(campaigns.id, outreachMessages.campaignId))
      .where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.contactId, id))).orderBy(desc(outreachMessages.createdAt)).limit(30);
    const settings = (await readSettings(tx, org)).settings;
    const reasons = contactReasons({
      email: contact.businessEmail, deleted: false, verification: contact.verificationStatus, countryCode: contact.countryCode,
      accountStatus: links[0]?.status ?? "excluded", allowedMarkets: settings.allowedMarkets, campaignMarkets: settings.allowedMarkets,
      approvedBasisMarkets: basis.filter((b) => b.reviewStatus === "approved").map((b) => b.marketCode), suppressed, hasHardBounce: history.some((h) => h.status === "bounced"),
    });
    return {
      contact: { ...contact, businessEmail: pii ? contact.businessEmail : maskEmail(contact.businessEmail), fullName: pii ? contact.fullName : `${contact.fullName.split(" ")[0]} •••` },
      accounts: links, sources, basis, suppressed, history, reasons,
    };
  });
}

export const basisInput = z.object({ marketCode: z.string().trim().toUpperCase().length(2), basisType: z.enum(["consent", "legitimate_interest_reviewed", "existing_relationship"]), sourceReference: z.string().trim().min(5).max(300) });

/** Records a reviewed lawful basis. Restricted to campaign approvers; the app does not infer one. */
export async function recordEligibility(ctx: Ctx, contactId: string, input: z.infer<typeof basisInput>): Promise<void> {
  authorize(ctx, "campaign:approve");
  await withTenant(ctx.organizationId, async (tx) => {
    const [c] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.organizationId, ctx.organizationId), eq(contacts.id, contactId)));
    if (!c) throw notFound("Contact");
    await tx.insert(eligibilityRecords).values({ ...input, organizationId: ctx.organizationId, contactId, purpose: "b2b_marketing", reviewedBy: ctx.userId, reviewStatus: "approved" });
    await audit(tx, ctx, { action: "eligibility.recorded", objectType: "contact", objectId: contactId, details: { market: input.marketCode, basis: input.basisType } });
  });
}

export async function setVerification(ctx: Ctx, contactId: string, status: (typeof verificationEnum.enumValues)[number], reason: string): Promise<void> {
  authorize(ctx, "contact:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(contacts).set({ verificationStatus: status, lastVerifiedAt: new Date() }).where(and(eq(contacts.organizationId, ctx.organizationId), eq(contacts.id, contactId))).returning({ id: contacts.id });
    if (!rows.length) throw notFound("Contact");
    const links = await tx.select().from(accountContacts).where(eq(accountContacts.contactId, contactId));
    for (const l of links) await scoreAccount(tx, ctx.organizationId, l.accountId);
    await audit(tx, ctx, { action: "contact.verification_changed", objectType: "contact", objectId: contactId, reason, details: { status } });
  });
}

/** Data-subject export of everything held about one contact. */
export async function exportContact(ctx: Ctx, contactId: string) {
  authorize(ctx, "privacy:erase");
  const data = await getContact(ctx, contactId);
  return withTenant(ctx.organizationId, async (tx) => {
    const replyRows = await tx.select().from(replies).where(and(eq(replies.organizationId, ctx.organizationId), eq(replies.contactId, contactId)));
    await audit(tx, ctx, { action: "privacy.contact_exported", objectType: "contact", objectId: contactId });
    return { ...data, replies: replyRows, exportedAt: new Date().toISOString() };
  });
}

/** Erases personal data while keeping a hashed suppression so the person cannot be re-imported and contacted. Blocked while a legal hold is in force. */
export async function eraseContact(ctx: Ctx, contactId: string, reason: string): Promise<void> {
  authorize(ctx, "privacy:erase");
  await withTenant(ctx.organizationId, (tx) => eraseContactInTx(tx, ctx, contactId, reason));
}

/** The erasure itself, for callers that already hold a tenant transaction (the data-subject workflow erases several records at once). */
export async function eraseContactInTx(tx: Tx, ctx: Ctx, contactId: string, reason: string): Promise<void> {
  {
    const org = ctx.organizationId;
    if ((await readSettings(tx, org)).settings.legalHold) throw conflict("A legal hold is in force, so personal data cannot be erased until an owner releases it.");
    const [c] = await tx.select().from(contacts).where(and(eq(contacts.organizationId, org), eq(contacts.id, contactId), isNull(contacts.deletedAt))).for("update");
    if (!c) throw notFound("Contact");
    await tx.insert(suppressions).values({ organizationId: org, contactId, emailHash: c.businessEmail ? emailHash(c.businessEmail) : undefined, reason: "Erasure request", source: "privacy", createdBy: ctx.userId }).onConflictDoNothing();
    await tx.update(outreachMessages).set({ renderedBody: null, subject: null }).where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.contactId, contactId)));
    await tx.update(outreachMessages).set({ status: "suppressed", failureCode: "SUPPRESSED" }).where(and(eq(outreachMessages.contactId, contactId), sql`${outreachMessages.status} in ('queued','deferred')`));
    await tx.update(replies).set({ bodyText: null, classification: null }).where(and(eq(replies.organizationId, org), eq(replies.contactId, contactId)));
    await tx.delete(contactSources).where(eq(contactSources.contactId, contactId));
    await tx.update(audienceMembers).set({ eligibilityStatus: "excluded", exclusionReason: "Erased" }).where(eq(audienceMembers.contactId, contactId));
    await tx.update(contacts).set({ fullName: "Erased contact", firstName: null, businessEmail: null, jobTitle: null, seniority: null, department: null, countryCode: null, verificationStatus: "invalid", deletedAt: new Date() }).where(eq(contacts.id, contactId));
    await audit(tx, ctx, { action: "privacy.contact_erased", objectType: "contact", objectId: contactId, reason });
  }
}
