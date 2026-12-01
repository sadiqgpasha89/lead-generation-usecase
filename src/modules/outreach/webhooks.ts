import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { outreachMessages, webhookEvents } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { hmac, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, invalid } from "@/lib/errors";
import { suppress } from "@/modules/governance/suppression";
import { recordReply } from "@/modules/replies/service";

export const SIGNATURE_HEADER = "x-kan-signature";
const TOLERANCE_SECONDS = 300;

export const webhookEvent = z.object({
  eventId: z.string().min(8).max(100),
  organizationId: z.uuid(),
  type: z.enum(["delivered", "deferred", "bounced", "complained", "unsubscribed", "reply"]),
  providerMessageId: z.string().min(4).max(200),
  occurredAt: z.iso.datetime(),
  bounceType: z.enum(["hard", "soft"]).optional(),
  reply: z.object({ id: z.string().min(4).max(100), text: z.string().max(20_000) }).optional(),
});
export type WebhookEvent = z.infer<typeof webhookEvent>;

export function signWebhook(rawBody: string, now = new Date()): string {
  const t = Math.floor(now.getTime() / 1000);
  return `t=${t},v1=${hmac(env().WEBHOOK_SECRET, `${t}.${rawBody}`)}`;
}

export function verifyWebhook(rawBody: string, header: string | null, now = new Date()): void {
  const match = /^t=(\d{10}),v1=([a-f0-9]{64})$/.exec(header ?? "");
  const fresh = match && Math.abs(now.getTime() / 1000 - Number(match[1])) <= TOLERANCE_SECONDS;
  if (!match || !fresh || !safeEqual(match[2]!, hmac(env().WEBHOOK_SECRET, `${match[1]}.${rawBody}`))) throw new AppError("INVALID_SIGNATURE", "Webhook signature is missing, invalid or expired.");
}

export type WebhookOutcome = { duplicate: boolean; replyId: string | null; organizationId: string };

/** Processes one verified event. Deduplication and its effects commit together, so a failed attempt can be redelivered. */
export async function processWebhook(provider: string, rawBody: string, signature: string | null, now = new Date()): Promise<WebhookOutcome> {
  verifyWebhook(rawBody, signature, now);
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    throw invalid("Body is not valid JSON.");
  }
  const parsed = webhookEvent.safeParse(json);
  if (!parsed.success) throw invalid("Event does not match the expected shape.");
  return applyWebhookEvent(provider, parsed.data, now);
}

/** Applies one already-authenticated, normalised provider event. Shared by every provider's verifier. */
export async function applyWebhookEvent(provider: string, e: WebhookEvent, now = new Date()): Promise<WebhookOutcome> {
  const org = e.organizationId;
  return withTenant(org, async (tx) => {
    const [message] = await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, org), eq(outreachMessages.providerMessageId, e.providerMessageId))).for("update");
    if (!message) throw new AppError("NOT_FOUND", "Unknown message.");
    const [event] = await tx.insert(webhookEvents).values({ organizationId: org, provider, providerEventId: e.eventId, eventType: e.type, occurredAt: new Date(e.occurredAt), processedAt: now, processingStatus: "processed" })
      .onConflictDoNothing().returning({ id: webhookEvents.id });
    if (!event) return { duplicate: true, replyId: null, organizationId: org };
    const set = (status: "delivered" | "bounced" | "complained" | "unsubscribed" | "deferred", extra: Record<string, unknown> = {}) =>
      tx.update(outreachMessages).set({ status, lastEventAt: now, ...extra }).where(eq(outreachMessages.id, message.id));
    const actor = { organizationId: org, actorType: "provider" as const };
    let replyId: string | null = null;
    switch (e.type) {
      case "delivered":
        // Late delivery events never overwrite a later state.
        if (message.status === "sent") await set("delivered", { deliveredAt: new Date(e.occurredAt) });
        break;
      case "deferred":
        if (message.status === "sent") await tx.update(outreachMessages).set({ failureSafeMessage: "Provider deferred delivery.", lastEventAt: now }).where(eq(outreachMessages.id, message.id));
        break;
      case "bounced":
        if (e.bounceType !== "soft") {
          await set("bounced", { failureCode: "HARD_BOUNCE" });
          await suppress(tx, actor, { contactId: message.contactId, reason: "Hard bounce", source: "webhook" });
        }
        break;
      case "complained":
        await set("complained");
        await suppress(tx, actor, { contactId: message.contactId, reason: "Spam complaint", source: "webhook" });
        break;
      case "unsubscribed":
        await set("unsubscribed");
        await suppress(tx, actor, { contactId: message.contactId, reason: "Provider unsubscribe", source: "webhook" });
        break;
      case "reply":
        if (!e.reply) throw invalid("Reply events require reply content.");
        replyId = (await recordReply(tx, org, { outreachMessageId: message.id, providerReplyId: e.reply.id, text: e.reply.text, receivedAt: new Date(e.occurredAt) })).id;
        break;
    }
    return { duplicate: false, replyId, organizationId: org };
  });
}
