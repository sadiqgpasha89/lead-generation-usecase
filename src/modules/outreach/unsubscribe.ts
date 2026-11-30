import { and, eq } from "drizzle-orm";
import { outreachMessages } from "@/db/schema";
import { withTenant, isUuid } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { suppress } from "@/modules/governance/suppression";
import { readUnsubscribeToken } from "./render";

export async function unsubscribe(token: string): Promise<void> {
  const data = readUnsubscribeToken(token);
  if (!data || !isUuid(data.organizationId) || !isUuid(data.messageId)) throw notFound("Unsubscribe link");
  await withTenant(data.organizationId, async (tx) => {
    const [m] = await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, data.organizationId), eq(outreachMessages.id, data.messageId)));
    if (!m) throw notFound("Unsubscribe link");
    await suppress(tx, { organizationId: data.organizationId, actorType: "recipient" }, { contactId: m.contactId, reason: "Unsubscribe link", source: "unsubscribe_link" });
    if (["sent", "delivered"].includes(m.status)) await tx.update(outreachMessages).set({ status: "unsubscribed", lastEventAt: new Date() }).where(eq(outreachMessages.id, m.id));
  });
}
