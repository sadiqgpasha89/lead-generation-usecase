import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { accounts, contacts, inboxThreads, replies, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { suppress } from "@/modules/governance/suppression";
import { searchKnowledgeBase } from "@/modules/knowledge/rag";

const ESCALATION_CATEGORIES = new Set(["complaint", "security_privacy_concern", "pricing_negotiation"]);

/** Ensures email replies are reflected in the unified engagement inbox idempotently. */
export async function syncRepliesToInbox(ctx: Ctx): Promise<void> {
  const rows = await withTenant(ctx.organizationId, (tx) =>
    tx.select({ reply: replies, accountName: accounts.legalName }).from(replies)
      .leftJoin(accounts, eq(accounts.id, replies.accountId))
      .where(eq(replies.organizationId, ctx.organizationId)).orderBy(desc(replies.receivedAt)).limit(100));
  if (!rows.length) return;
  await withTenant(ctx.organizationId, async (tx) => {
    for (const r of rows) {
      const escalate = ESCALATION_CATEGORIES.has(r.reply.category);
      await tx.insert(inboxThreads).values({
        organizationId: ctx.organizationId,
        channel: "email_reply",
        sourceType: "reply",
        sourceId: r.reply.id,
        accountId: r.reply.accountId,
        contactId: r.reply.contactId,
        subject: `Email reply (${r.accountName ?? "Unknown account"})`,
        preview: (r.reply.bodyText ?? "No text").slice(0, 240),
        category: r.reply.category,
        priority: escalate ? "urgent" : r.reply.reviewRequired ? "high" : "normal",
        slaDueAt: new Date(r.reply.receivedAt.getTime() + (escalate ? 2 : 12) * 3_600_000),
        status: escalate ? "escalated" : r.reply.reviewedAt ? "resolved" : "open",
        escalatedReason: escalate ? `Auto-escalated category: ${r.reply.category}` : null,
      }).onConflictDoNothing();
    }
  });
}

export async function listInboxThreads(ctx: Ctx, filters: { channel?: string; status?: string } = {}) {
  authorize(ctx, "data:read");
  await syncRepliesToInbox(ctx);
  const pii = can(ctx.role, "contact:read_pii");
  const rows = await withTenant(ctx.organizationId, (tx) =>
    tx.select({
      thread: inboxThreads,
      accountName: accounts.legalName,
      contactName: contacts.fullName,
      assigneeName: users.displayName,
    }).from(inboxThreads)
      .leftJoin(accounts, eq(accounts.id, inboxThreads.accountId))
      .leftJoin(contacts, eq(contacts.id, inboxThreads.contactId))
      .leftJoin(users, eq(users.id, inboxThreads.assignedTo))
      .where(and(
        eq(inboxThreads.organizationId, ctx.organizationId),
        filters.channel ? eq(inboxThreads.channel, filters.channel) : undefined,
        filters.status ? eq(inboxThreads.status, filters.status) : undefined,
      ))
      .orderBy(desc(inboxThreads.createdAt)).limit(100));
  return rows.map((r) => ({
    ...r,
    contactName: r.contactName ? (pii ? r.contactName : `${r.contactName.split(" ")[0]} •••`) : null,
    thread: pii ? r.thread : { ...r.thread, preview: "Restricted PII" },
  }));
}

export const inboxActionInput = z.object({
  status: z.enum(["open", "in_progress", "escalated", "resolved"]).optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  assignedTo: z.uuid().optional(),
  escalatedReason: z.string().trim().max(400).optional(),
});

export async function updateInboxThread(ctx: Ctx, threadId: string, input: z.infer<typeof inboxActionInput>) {
  authorize(ctx, "reply:review");
  await withTenant(ctx.organizationId, async (tx) => {
    const [existing] = await tx.select().from(inboxThreads).where(and(eq(inboxThreads.organizationId, ctx.organizationId), eq(inboxThreads.id, threadId)));
    if (!existing) throw notFound("Inbox thread");
    await tx.update(inboxThreads).set({
      status: input.status ?? existing.status,
      priority: input.priority ?? existing.priority,
      assignedTo: input.assignedTo ?? existing.assignedTo,
      escalatedReason: input.escalatedReason ?? existing.escalatedReason,
    }).where(eq(inboxThreads.id, threadId));
    await audit(tx, ctx, { action: "inbox.updated", objectType: "inbox_thread", objectId: threadId, details: input });
  });
}

export async function suggestInboxReply(ctx: Ctx, threadId: string): Promise<{ draft: string; citations: string[] }> {
  authorize(ctx, "reply:review");
  const thread = await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select().from(inboxThreads).where(and(eq(inboxThreads.organizationId, ctx.organizationId), eq(inboxThreads.id, threadId)));
    if (!row) throw notFound("Inbox thread");
    return row;
  });
  const hits = await searchKnowledgeBase(ctx, { query: `${thread.subject} ${thread.preview}`, approvedOnly: true, limit: 2 });
  const kbBody = hits.length ? `\n\nReference (${hits[0]!.title}): ${hits[0]!.content}` : "";
  const draft = `Thank you for reaching out regarding ${thread.subject}.${kbBody}\n\nNote: This is an AI-assisted draft grounded in approved KB content and is not sent automatically. Review and edit before sending.`;
  await withTenant(ctx.organizationId, (tx) => tx.update(inboxThreads).set({ suggestedReply: draft }).where(eq(inboxThreads.id, threadId)).then(() => undefined));
  return { draft, citations: hits.map((h) => h.title) };
}

export async function suppressFromInbox(ctx: Ctx, threadId: string, reason: string): Promise<void> {
  authorize(ctx, "suppression:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [thread] = await tx.select().from(inboxThreads).where(and(eq(inboxThreads.organizationId, ctx.organizationId), eq(inboxThreads.id, threadId))).for("update");
    if (!thread) throw notFound("Inbox thread");
    if (thread.contactId) {
      await suppress(tx, ctx, { contactId: thread.contactId, reason, source: "inbox_action" });
    }
    await tx.update(inboxThreads).set({ status: "resolved", escalatedReason: `Suppressed: ${reason}` }).where(eq(inboxThreads.id, threadId));
    await audit(tx, ctx, { action: "inbox.suppressed", objectType: "inbox_thread", objectId: threadId, reason });
  });
}
