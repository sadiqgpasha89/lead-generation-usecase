import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  chatMessages, chatSessions, contactSources, contacts, eligibilityRecords, inboundSubmissions, inboxThreads, outreachMessages, privacyRequests, replies, suppressions,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { conflict, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { eraseContactInTx } from "@/modules/contacts/service";
import { readSettings } from "@/modules/governance/kill-switch";
import { emailHash, normalizeEmail } from "@/modules/governance/suppression";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * Data-subject requests. A request is a tracked case with a due date; the address is kept only as a hash (for matching) and a masked form (for display).
 * Matching is by exact business email across contacts, website form submissions and chat sessions. Fulfilling a request is audited and records counts, not content.
 * Erasure removes or redacts personal data in those records, adds a hashed suppression so the person cannot be re-imported and contacted, and is refused while a legal hold is in force.
 * Out of scope here: copies held by email/data providers or in HubSpot, backups, and the audit log (which holds identifiers, not message content).
 */
export const DEADLINE_DAYS = 30;
const HASH_SQL = (col: string) => sql.raw(`encode(sha256(convert_to(lower(${col}), 'UTF8')), 'hex')`);

export const openInput = z.object({
  kind: z.enum(["access", "erasure"]), email: z.email().max(200), receivedAt: z.coerce.date().max(new Date(Date.now() + 86_400_000)).optional(),
  note: z.string().trim().max(500).optional(),
});

export const maskEmail = (email: string): string => { const [l = "", d = ""] = normalizeEmail(email).split("@"); return `${l.slice(0, 1)}***@${d}`; };

export async function openRequest(ctx: Ctx, input: z.infer<typeof openInput>): Promise<{ id: string; dueAt: Date }> {
  authorize(ctx, "privacy:erase");
  const received = input.receivedAt ?? new Date();
  const dueAt = new Date(received.getTime() + DEADLINE_DAYS * 86_400_000);
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(privacyRequests).values({
      organizationId: ctx.organizationId, kind: input.kind, subjectHash: emailHash(input.email), subjectMask: maskEmail(input.email), receivedAt: received, dueAt, note: input.note, createdBy: ctx.userId,
    }).onConflictDoNothing().returning({ id: privacyRequests.id });
    if (!row) throw conflict("There is already an open request of this kind for this person.");
    await audit(tx, ctx, { action: "privacy.request_opened", objectType: "privacy_request", objectId: row.id, details: { kind: input.kind, dueAt: dueAt.toISOString() } });
    return { id: row.id, dueAt };
  });
}

type Holdings = { contactIds: string[]; submissionIds: string[]; chatIds: string[] };

async function holdings(tx: Tx, org: string, hash: string): Promise<Holdings> {
  const [c, s, ch] = await Promise.all([
    tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.organizationId, org), sql`${contacts.businessEmail} is not null`, sql`${HASH_SQL("contacts.business_email")} = ${hash}`)),
    tx.select({ id: inboundSubmissions.id }).from(inboundSubmissions).where(and(eq(inboundSubmissions.organizationId, org), sql`${HASH_SQL("inbound_submissions.email")} = ${hash}`)),
    tx.select({ id: chatSessions.id }).from(chatSessions).where(and(eq(chatSessions.organizationId, org), sql`${chatSessions.visitorEmail} is not null`, sql`${HASH_SQL("chat_sessions.visitor_email")} = ${hash}`)),
  ]);
  return { contactIds: c.map((x) => x.id), submissionIds: s.map((x) => x.id), chatIds: ch.map((x) => x.id) };
}

async function loadOpen(tx: Tx, org: string, id: string, kind: "access" | "erasure") {
  const [r] = await tx.select().from(privacyRequests).where(and(eq(privacyRequests.organizationId, org), eq(privacyRequests.id, id))).for("update");
  if (!r) throw notFound("Privacy request");
  if (r.kind !== kind) throw conflict(`This is an ${r.kind} request.`);
  if (r.status !== "open") throw conflict(`This request is already ${r.status}.`);
  return r;
}

/** What would be found, as counts only. Lets a handler confirm there is something to act on before deciding. */
export async function previewRequest(ctx: Ctx, id: string) {
  authorize(ctx, "privacy:erase");
  return withTenant(ctx.organizationId, async (tx) => {
    const [r] = await tx.select().from(privacyRequests).where(and(eq(privacyRequests.organizationId, ctx.organizationId), eq(privacyRequests.id, id)));
    if (!r) throw notFound("Privacy request");
    const h = await holdings(tx, ctx.organizationId, r.subjectHash);
    return { contacts: h.contactIds.length, formSubmissions: h.submissionIds.length, chatSessions: h.chatIds.length, legalHold: Boolean((await readSettings(tx, ctx.organizationId)).settings.legalHold) };
  });
}

/** Everything held about the person in the matched records. Marks the request completed and records counts only. */
export async function fulfilAccess(ctx: Ctx, id: string) {
  authorize(ctx, "privacy:erase");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const r = await loadOpen(tx, org, id, "access");
    const h = await holdings(tx, org, r.subjectHash);
    const contactRows = h.contactIds.length ? await tx.select().from(contacts).where(inArray(contacts.id, h.contactIds)) : [];
    const bundle = {
      requestId: r.id, subject: r.subjectMask, receivedAt: r.receivedAt, exportedAt: new Date().toISOString(),
      contacts: contactRows,
      sources: h.contactIds.length ? await tx.select().from(contactSources).where(inArray(contactSources.contactId, h.contactIds)) : [],
      lawfulBasisRecords: h.contactIds.length ? await tx.select().from(eligibilityRecords).where(inArray(eligibilityRecords.contactId, h.contactIds)) : [],
      messagesSent: h.contactIds.length ? await tx.select({ id: outreachMessages.id, status: outreachMessages.status, subject: outreachMessages.subject, body: outreachMessages.renderedBody, sentAt: outreachMessages.sentAt }).from(outreachMessages).where(inArray(outreachMessages.contactId, h.contactIds)).orderBy(asc(outreachMessages.createdAt)) : [],
      replies: h.contactIds.length ? await tx.select({ id: replies.id, category: replies.category, body: replies.bodyText, receivedAt: replies.receivedAt }).from(replies).where(inArray(replies.contactId, h.contactIds)) : [],
      formSubmissions: h.submissionIds.length ? await tx.select().from(inboundSubmissions).where(inArray(inboundSubmissions.id, h.submissionIds)) : [],
      chatSessions: h.chatIds.length ? await tx.select().from(chatSessions).where(inArray(chatSessions.id, h.chatIds)) : [],
      chatMessages: h.chatIds.length ? await tx.select({ sessionId: chatMessages.sessionId, role: chatMessages.role, content: chatMessages.content, createdAt: chatMessages.createdAt }).from(chatMessages).where(inArray(chatMessages.sessionId, h.chatIds)).orderBy(asc(chatMessages.createdAt)) : [],
    };
    const outcome = { contacts: contactRows.length, formSubmissions: h.submissionIds.length, chatSessions: h.chatIds.length };
    await tx.update(privacyRequests).set({ status: "completed", completedAt: new Date(), handledBy: ctx.userId, outcome }).where(eq(privacyRequests.id, id));
    await audit(tx, ctx, { action: "privacy.request_access_fulfilled", objectType: "privacy_request", objectId: id, details: outcome });
    return bundle;
  });
}

export const eraseInput = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) });

/** Erases the matched records in one transaction, so a failure leaves nothing half erased. */
export async function fulfilErasure(ctx: Ctx, id: string, input: z.infer<typeof eraseInput>) {
  authorize(ctx, "privacy:erase");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const r = await loadOpen(tx, org, id, "erasure");
    if ((await readSettings(tx, org)).settings.legalHold) throw conflict("A legal hold is in force, so personal data cannot be erased until an owner releases it. The request stays open and its due date keeps running.");
    const h = await holdings(tx, org, r.subjectHash);
    for (const contactId of h.contactIds) await eraseContactInTx(tx, ctx, contactId, input.reason);
    if (h.submissionIds.length) {
      for (const sid of h.submissionIds) await tx.update(inboundSubmissions).set({ email: `erased-${sid.slice(0, 8)}@erased.invalid`, fullName: "Erased", answers: {}, contactId: null }).where(eq(inboundSubmissions.id, sid));
    }
    if (h.chatIds.length) await tx.delete(chatSessions).where(inArray(chatSessions.id, h.chatIds)); // messages cascade
    const threadFilter = [
      h.contactIds.length ? inArray(inboxThreads.contactId, h.contactIds) : sql`false`,
      h.submissionIds.length ? and(eq(inboxThreads.sourceType, "inbound_submission"), inArray(inboxThreads.sourceId, h.submissionIds)) : sql`false`,
      h.chatIds.length ? and(eq(inboxThreads.sourceType, "chat_session"), inArray(inboxThreads.sourceId, h.chatIds)) : sql`false`,
    ];
    const redacted = await tx.update(inboxThreads).set({ subject: "[erased]", preview: "[erased]", suggestedReply: null }).where(and(eq(inboxThreads.organizationId, org), sql`(${sql.join(threadFilter, sql` or `)})`)).returning({ id: inboxThreads.id });
    // Suppress the address even when no contact record existed, so a later import cannot reach the person.
    await tx.insert(suppressions).values({ organizationId: org, emailHash: r.subjectHash, reason: "Erasure request", source: "privacy", createdBy: ctx.userId }).onConflictDoNothing();
    const outcome = { contacts: h.contactIds.length, formSubmissions: h.submissionIds.length, chatSessions: h.chatIds.length, inboxThreads: redacted.length };
    await tx.update(privacyRequests).set({ status: "completed", completedAt: new Date(), handledBy: ctx.userId, outcome }).where(eq(privacyRequests.id, id));
    await audit(tx, ctx, { action: "privacy.request_erasure_fulfilled", objectType: "privacy_request", objectId: id, reason: input.reason, details: outcome });
    return outcome;
  });
}

export const rejectInput = z.object({ reason: z.string().trim().min(3, "Say why, for example that identity could not be confirmed").max(500) });

export async function rejectRequest(ctx: Ctx, id: string, input: z.infer<typeof rejectInput>): Promise<void> {
  authorize(ctx, "privacy:erase");
  await withTenant(ctx.organizationId, async (tx) => {
    const [r] = await tx.select().from(privacyRequests).where(and(eq(privacyRequests.organizationId, ctx.organizationId), eq(privacyRequests.id, id))).for("update");
    if (!r) throw notFound("Privacy request");
    if (r.status !== "open") throw conflict(`This request is already ${r.status}.`);
    await tx.update(privacyRequests).set({ status: "rejected", completedAt: new Date(), handledBy: ctx.userId, note: input.reason }).where(eq(privacyRequests.id, id));
    await audit(tx, ctx, { action: "privacy.request_rejected", objectType: "privacy_request", objectId: id, reason: input.reason });
  });
}

export async function listRequests(ctx: Ctx) {
  authorize(ctx, "privacy:erase");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select().from(privacyRequests).where(eq(privacyRequests.organizationId, ctx.organizationId))
      .orderBy(sql`case when ${privacyRequests.status} = 'open' then 0 else 1 end`, asc(privacyRequests.dueAt), desc(privacyRequests.createdAt)).limit(100);
    const now = Date.now();
    return rows.map((r) => ({ ...r, overdue: r.status === "open" && r.dueAt.getTime() < now, daysLeft: r.status === "open" ? Math.ceil((r.dueAt.getTime() - now) / 86_400_000) : null }));
  });
}
