import { and, eq } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { systemDb } from "@/db/client";
import { outreachMessages } from "@/db/schema";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, invalid } from "@/lib/errors";
import { applyWebhookEvent, type WebhookEvent, type WebhookOutcome } from "./webhooks";

const TOLERANCE_SECONDS = 300;

/**
 * Standard Webhooks / Svix signature, as used by Resend: HMAC-SHA256 over "<id>.<timestamp>.<body>" keyed with the
 * base64 part of the "whsec_..." secret; the header holds one or more space separated "v1,<base64>" values.
 */
export function verifySvixSignature(rawBody: string, headers: { id: string | null; timestamp: string | null; signature: string | null }, secret: string, now = new Date()): void {
  const { id, timestamp, signature } = headers;
  const age = timestamp && /^\d{9,11}$/.test(timestamp) ? Math.abs(now.getTime() / 1000 - Number(timestamp)) : Number.POSITIVE_INFINITY;
  if (!id || !signature || !(age <= TOLERANCE_SECONDS)) throw new AppError("INVALID_SIGNATURE", "Webhook signature is missing, invalid or expired.");
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  const ok = signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    return version === "v1" && Boolean(value) && safeEqual(value!, expected);
  });
  if (!ok) throw new AppError("INVALID_SIGNATURE", "Webhook signature is missing, invalid or expired.");
}

export function signSvix(rawBody: string, id: string, timestamp: string, secret: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64")}`;
}

const TYPE_MAP: Record<string, WebhookEvent["type"] | undefined> = {
  "email.delivered": "delivered",
  "email.delivery_delayed": "deferred",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

/** Maps a Resend event to the internal shape. Unsupported event types return null and are acknowledged without effect. */
export async function processResendWebhook(rawBody: string, headers: { id: string | null; timestamp: string | null; signature: string | null }, now = new Date()): Promise<WebhookOutcome | null> {
  const secret = env().RESEND_WEBHOOK_SECRET;
  if (!secret) throw new AppError("PROVIDER_UNAVAILABLE", "RESEND_WEBHOOK_SECRET is not configured.");
  verifySvixSignature(rawBody, headers, secret, now);
  let body: { type?: string; created_at?: string; data?: { email_id?: string; bounce?: { type?: string } } };
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw invalid("Body is not valid JSON.");
  }
  const type = body.type ? TYPE_MAP[body.type] : undefined;
  const providerMessageId = body.data?.email_id;
  if (!type || !providerMessageId) return null;
  // The tenant is derived from our own record of the message, never from the payload.
  const [row] = await systemDb().select({ organizationId: outreachMessages.organizationId }).from(outreachMessages)
    .where(and(eq(outreachMessages.provider, "resend"), eq(outreachMessages.providerMessageId, providerMessageId)));
  if (!row) throw new AppError("NOT_FOUND", "Unknown message.");
  const occurred = body.created_at && !Number.isNaN(Date.parse(body.created_at)) ? new Date(body.created_at) : now;
  return applyWebhookEvent("resend", {
    eventId: headers.id!, organizationId: row.organizationId, type, providerMessageId, occurredAt: occurred.toISOString(),
    ...(type === "bounced" ? { bounceType: body.data?.bounce?.type?.toLowerCase() === "permanent" ? ("hard" as const) : ("soft" as const) } : {}),
  }, now);
}
