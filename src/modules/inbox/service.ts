import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, contacts, inboxThreads, memberships, replies, users } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { suppress } from "@/modules/governance/suppression";
import { searchKnowledgeBase } from "@/modules/knowledge/rag";

const ESCALATION_CATEGORIES = new Set(["complaint", "security_privacy_concern", "pricing_negotiation"]);

/**
 * Mirrors one email reply into the unified inbox. Called inside the transaction that creates, classifies or reviews the
 * reply, so the inbox is current without any write on the read path. A person's triage (status, owner) is preserved:
 * only a still-open thread follows the reply, and escalation always wins.
 */
export async function ensureReplyThread(tx: Tx, organizationId: string, replyId: string): Promise<void> {
  const [row] = await tx.select({ reply: replies, accountName: accounts.legalName }).from(replies)
    .leftJoin(accounts, eq(accounts.id, replies.accountId))
    .where(and(eq(replies.organizationId, organizationId), eq(replies.id, replyId)));
  if (!row) return;
  const r = row.reply;
  const escalate = ESCALATION_CATEGORIES.has(r.category);
  const status = escalate ? "escalated" : r.reviewedAt ? "resolved" : "open";
  const values = {
    organizationId, channel: "email_reply", sourceType: "reply", sourceId: r.id, accountId: r.accountId, contactId: r.contactId,
    subject: `Email reply (${row.accountName ?? "Unknown account"})`, preview: (r.bodyText ?? "No text").slice(0, 240), category: r.category,
    priority: escalate ? "urgent" : r.reviewRequired ? "high" : "normal", slaDueAt: new Date(r.receivedAt.getTime() + (escalate ? 2 : 12) * 3_600_000),
    status, escalatedReason: escalate ? `Auto-escalated category: ${r.category}` : null,
  };
  await tx.insert(inboxThreads).values(values).onConflictDoUpdate({
    target: [inboxThreads.organizationId, inboxThreads.sourceType, inboxThreads.sourceId],
    set: {
      category: values.category, preview: values.preview, priority: values.priority,
      escalatedReason: sql`coalesce(excluded.escalated_reason, ${inboxThreads.escalatedReason})`,
      status: sql`case when excluded.status = 'escalated' then 'escalated' when ${inboxThreads.status} = 'open' then excluded.status else ${inboxThreads.status} end`,
    },
  });
}

/** Backfill for replies that predate the inbox. Scheduled maintenance only; never called from a read. */
export async function syncRepliesToInbox(organizationId: string): Promise<number> {
  return withTenant(organizationId, async (tx) => {
    const rows = await tx.select({ id: replies.id }).from(replies).where(eq(replies.organizationId, organizationId)).orderBy(desc(replies.receivedAt)).limit(200);
    for (const r of rows) await ensureReplyThread(tx, organizationId, r.id);
    return rows.length;
  });
}

export async function listInboxThreads(ctx: Ctx, filters: { channel?: string; status?: string } = {}) {
  authorize(ctx, "data:read");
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
    if (input.assignedTo) {
      // users and memberships are not tenant-owned rows, so membership is checked explicitly.
      const [member] = await tx.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.organizationId, ctx.organizationId), eq(memberships.userId, input.assignedTo), eq(memberships.status, "active")));
      if (!member) throw notFound("Assignee");
    }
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
