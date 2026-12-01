import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { accounts, audienceMembers, campaigns, contacts, outreachMessages, replies } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { detectPromptInjection, sanitizeUntrustedText } from "@/lib/sanitize";
import { replyAgent, REPLY_CATEGORIES, type ReplyCategory } from "@/modules/agents/definitions";
import { runAgent } from "@/modules/agents/runtime";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { ensureReplyThread } from "@/modules/inbox/service";
import { suppress } from "@/modules/governance/suppression";
import { createHandoff } from "@/modules/sales/handoff";
import { scoreAccount } from "@/modules/scoring/service";

export const POSITIVE: ReplyCategory[] = ["positive_interest", "meeting_request", "information_request"];
const REVIEW_ALWAYS: ReplyCategory[] = [
  "complaint", "unknown", "unsubscribe", "wrong_person", "referral", "objection",
  "security_privacy_concern", "pricing_negotiation",
];
const REVIEW_THRESHOLD = 0.8;

/** Opt-outs and complaints are detected by rules, before and independently of any model. */
export function deterministicCategory(text: string): "unsubscribe" | "complaint" | null {
  const own = text.split(/\n\s*(>|On .{0,80}wrote:|-{2,})/)[0]!.slice(0, 5000); // ignore quoted thread and our own footer
  if (/\b(spam|report(ing)? (you|this)|harass|legal action|complaint|gdpr|data protection (authority|request))\b/i.test(own)) return "complaint";
  if (/\bunsubscribe\b|\bopt(ing)?[- ]?out\b|\bremove me\b|\bstop (emailing|contacting|sending)\b|\bdo not (contact|email)\b|\bdon'?t (contact|email) me\b|^\s*stop\.?\s*$/i.test(own)) return "unsubscribe";
  return null;
}

/** Stores an inbound reply once, stops the sequence and applies any opt-out in the same transaction. */
export async function recordReply(tx: Tx, organizationId: string, input: { outreachMessageId: string; providerReplyId: string; text: string; receivedAt: Date }): Promise<{ id: string; created: boolean }> {
  const [m] = await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, organizationId), eq(outreachMessages.id, input.outreachMessageId)));
  if (!m) throw notFound("Message");
  const text = sanitizeUntrustedText(input.text, 5000);
  const injection = detectPromptInjection(text);
  const rule = deterministicCategory(text);
  const [row] = await tx.insert(replies).values({
    organizationId, outreachMessageId: m.id, campaignId: m.campaignId, accountId: m.accountId, contactId: m.contactId, providerReplyId: input.providerReplyId,
    bodyText: text, receivedAt: input.receivedAt, category: rule ?? "unknown", confidence: rule ? 1 : null, reviewRequired: true,
    classification: rule ? { rationale: "Matched a deterministic opt-out or complaint rule.", evidenceSpans: [], expressedNeed: null, nextAction: "Suppressed automatically. Review if a response is required.", method: "deterministic" as const } : null,
  }).onConflictDoNothing().returning({ id: replies.id });
  if (!row) {
    const [existing] = await tx.select({ id: replies.id }).from(replies).where(and(eq(replies.organizationId, organizationId), eq(replies.providerReplyId, input.providerReplyId)));
    return { id: existing!.id, created: false };
  }
  if (injection.flagged) {
    await audit(tx, { organizationId, actorType: "system" }, {
      action: "security.prompt_injection_flagged", objectType: "reply", objectId: row.id, outcome: "blocked",
      details: { signals: injection.signals },
    });
  }
  // An automatic out-of-office does not end the sequence.
  const autoReply = !rule && /out of (the )?office|auto(matic)?[- ]reply/i.test(text);
  if (!autoReply) {
    await tx.update(outreachMessages).set({ status: rule === "unsubscribe" ? "unsubscribed" : rule === "complaint" ? "complained" : "replied", lastEventAt: input.receivedAt }).where(eq(outreachMessages.id, m.id));
    await tx.update(outreachMessages).set({ status: "cancelled", failureCode: "ALREADY_REPLIED", failureSafeMessage: "Sequence stopped by a reply." })
      .where(and(eq(outreachMessages.organizationId, organizationId), eq(outreachMessages.campaignId, m.campaignId), eq(outreachMessages.contactId, m.contactId), inArray(outreachMessages.status, ["queued", "deferred"])));
  }
  if (rule) await suppress(tx, { organizationId, actorType: "recipient" }, { contactId: m.contactId, reason: rule === "complaint" ? "Complaint reply" : "Unsubscribe reply", source: "reply" });
  await scoreAccount(tx, organizationId, m.accountId);
  await ensureReplyThread(tx, organizationId, row.id);
  return { id: row.id, created: true };
}

export async function classifyReply(organizationId: string, replyId: string, runId: string): Promise<{ category: string; review: boolean }> {
  const loaded = await withTenant(organizationId, async (tx) => {
    const [row] = await tx.select({ reply: replies, subject: outreachMessages.subject }).from(replies).leftJoin(outreachMessages, eq(outreachMessages.id, replies.outreachMessageId))
      .where(and(eq(replies.organizationId, organizationId), eq(replies.id, replyId)));
    if (!row) throw notFound("Reply");
    return row;
  });
  const { reply } = loaded;
  if (reply.classification || reply.reviewedAt || !reply.bodyText) return { category: reply.category, review: reply.reviewRequired };
  const injection = detectPromptInjection(reply.bodyText);
  const output = await runAgent(organizationId, runId, "classify", replyAgent, { reply: reply.bodyText, subject: loaded.subject ?? "" });
  const review = injection.flagged || output.confidence < REVIEW_THRESHOLD || REVIEW_ALWAYS.includes(output.category);
  await withTenant(organizationId, async (tx) => {
    await tx.update(replies).set({
      category: output.category, confidence: output.confidence, reviewRequired: review,
      classification: { rationale: output.summary, evidenceSpans: output.evidenceSpans.filter((s) => reply.bodyText!.includes(s)), expressedNeed: output.expressedNeed, nextAction: output.nextAction, method: "model" },
    }).where(eq(replies.id, replyId));
    // A model may only ever add protection, never remove it.
    if ((output.category === "unsubscribe" || output.category === "complaint") && reply.contactId) await suppress(tx, { organizationId, actorType: "agent" }, { contactId: reply.contactId, reason: `Reply classified as ${output.category}`, source: "reply_classifier" });
    if (reply.accountId) await scoreAccount(tx, organizationId, reply.accountId);
    await ensureReplyThread(tx, organizationId, replyId);
  });
  if (!review && POSITIVE.includes(output.category)) await createHandoff(organizationId, replyId, runId);
  return { category: output.category, review };
}

/** A human confirms or corrects the category. Suppression already applied is never lifted here. */
export async function reviewReply(ctx: Ctx, replyId: string, category: ReplyCategory): Promise<{ handoff: boolean }> {
  authorize(ctx, "reply:review");
  await withTenant(ctx.organizationId, async (tx) => {
    const [r] = await tx.select().from(replies).where(and(eq(replies.organizationId, ctx.organizationId), eq(replies.id, replyId))).for("update");
    if (!r) throw notFound("Reply");
    await tx.update(replies).set({ category, reviewRequired: false, reviewedBy: ctx.userId, reviewedAt: new Date() }).where(eq(replies.id, replyId));
    if ((category === "unsubscribe" || category === "complaint" || category === "not_interested") && r.contactId) await suppress(tx, ctx, { contactId: r.contactId, reason: `Reviewed reply: ${category}`, source: "reply_review" });
    if (r.accountId) await scoreAccount(tx, ctx.organizationId, r.accountId);
    await ensureReplyThread(tx, ctx.organizationId, replyId);
    await audit(tx, ctx, { action: "reply.reviewed", objectType: "reply", objectId: replyId, details: { category, previous: r.category } });
  });
  return { handoff: POSITIVE.includes(category) };
}

export async function listReplies(ctx: Ctx, campaignId?: string) {
  authorize(ctx, "data:read");
  const pii = can(ctx.role, "contact:read_pii");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select({ reply: replies, contactName: contacts.fullName, accountName: accounts.legalName, campaignName: campaigns.name }).from(replies)
      .leftJoin(contacts, eq(contacts.id, replies.contactId)).leftJoin(accounts, eq(accounts.id, replies.accountId)).leftJoin(campaigns, eq(campaigns.id, replies.campaignId))
      .where(and(eq(replies.organizationId, ctx.organizationId), campaignId ? eq(replies.campaignId, campaignId) : undefined))
      .orderBy(sql`${replies.reviewRequired} desc`, desc(replies.receivedAt)).limit(100);
    return pii ? rows : rows.map((r) => ({ ...r, contactName: "Restricted", reply: { ...r.reply, bodyText: null, classification: null } }));
  });
}

export async function pausedRecipients(ctx: Ctx, campaignId: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ contactId: audienceMembers.contactId, name: contacts.fullName, paused: audienceMembers.paused, status: audienceMembers.eligibilityStatus }).from(audienceMembers)
      .innerJoin(contacts, eq(contacts.id, audienceMembers.contactId)).innerJoin(campaigns, eq(campaigns.id, audienceMembers.campaignId))
      .where(and(eq(audienceMembers.organizationId, ctx.organizationId), eq(audienceMembers.campaignId, campaignId), eq(audienceMembers.eligibilityStatus, "included"))));
}

export { REPLY_CATEGORIES };
