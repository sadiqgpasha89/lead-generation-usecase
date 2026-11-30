import { eq } from "drizzle-orm";
import { organizations, type OrgSettings } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "./permissions";

export async function readSettings(tx: Tx, organizationId: string, lock = false) {
  const query = tx.select().from(organizations).where(eq(organizations.id, organizationId));
  const [org] = await (lock ? query.for("update") : query);
  if (!org) throw notFound("Organization");
  return org;
}

export async function setOutboundPaused(ctx: Ctx, paused: boolean, reason: string): Promise<void> {
  authorize(ctx, paused ? "outbound:pause" : "outbound:resume");
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    const settings: OrgSettings = { ...org.settings, outboundPaused: paused, outboundPauseReason: paused ? reason : undefined };
    await tx.update(organizations).set({ settings }).where(eq(organizations.id, ctx.organizationId));
    await audit(tx, ctx, { action: paused ? "outbound.paused" : "outbound.resumed", objectType: "organization", objectId: ctx.organizationId, reason });
  });
}
