import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { outreachMessages } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, conflict, notFound } from "@/lib/errors";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { emailProvider } from "@/modules/integrations/email";
import { processWebhook, signWebhook, type WebhookEvent } from "./webhooks";

export const simulateInput = z.object({ messageId: z.uuid(), type: z.enum(["delivered", "bounced", "complained", "unsubscribed", "reply"]), text: z.string().trim().max(2000).optional() });

/**
 * Demo only. Produces a signed provider event for a simulated message and sends it through the real webhook
 * processor, so signature checks, deduplication and suppression behave exactly as they would for a provider.
 */
export async function simulateProviderEvent(ctx: Ctx, input: z.infer<typeof simulateInput>) {
  authorize(ctx, "campaign:write");
  if (!env().DEMO_MODE || !emailProvider().simulated) throw new AppError("FORBIDDEN", "The event simulator is available only in demo mode.");
  const message = await withTenant(ctx.organizationId, async (tx) => {
    const [m] = await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, ctx.organizationId), eq(outreachMessages.id, input.messageId)));
    if (!m) throw notFound("Message");
    return m;
  });
  if (!message.providerMessageId) throw conflict("This message has not been sent yet.");
  const id = randomToken(12);
  const event: WebhookEvent = {
    eventId: `sim_${id}`, organizationId: ctx.organizationId, type: input.type, providerMessageId: message.providerMessageId, occurredAt: new Date().toISOString(),
    ...(input.type === "bounced" ? { bounceType: "hard" as const } : {}),
    ...(input.type === "reply" ? { reply: { id: `simreply_${id}`, text: input.text || "Thanks, this sounds relevant. Can we schedule a call next week?" } } : {}),
  };
  const raw = JSON.stringify(event);
  return processWebhook("mock-email", raw, signWebhook(raw));
}
