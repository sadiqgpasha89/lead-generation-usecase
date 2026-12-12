import { and, eq } from "drizzle-orm";
import { campaigns } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { errorResponse, json, newRequestId } from "@/lib/http";
import { allOrganizationIds, runMaintenance } from "@/modules/admin/service";
import { reverifyStale } from "@/modules/enrichment/reverify";
import { cleanTechnicalData, runRetention } from "@/modules/retention/service";
import { processCampaign } from "@/modules/outreach/service";
import { dispatchAlerts } from "@/modules/security/alerts";
import { drainRuns, expireWorkflowApprovals } from "@/modules/workflows/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Safety net: expires signals, applies retention, reconciles deliveries and dispatches overdue messages. */
export async function GET(request: Request) {
  const requestId = newRequestId();
  try {
    const secret = env().CRON_SECRET;
    if (!secret || !safeEqual(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) throw new AppError("UNAUTHENTICATED", "Not authorised.");
    const summary = [];
    for (const org of await allOrganizationIds()) {
      const result = await runMaintenance(org);
      const active = await withTenant(org, (tx) => tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.organizationId, org), eq(campaigns.status, "active"))));
      let sent = 0;
      for (const c of active) sent += (await processCampaign(org, c.id)).sent;
      await expireWorkflowApprovals(org);
      await dispatchAlerts(org);
      const workflows = await drainRuns(org);
      const retention = await runRetention(org, null, { dryRun: false });
      const reverified = await reverifyStale(org, null);
      summary.push({ ...result, sent, reverification: reverified.status, reverified: reverified.checked, workflowRunsProcessed: workflows.processed, retention: retention.status, retentionDeleted: retention.results.reduce((n, r) => n + r.deleted, 0) });
    }
    const technical = await cleanTechnicalData();
    return json({ data: summary, meta: { requestId, technical } }, 200, requestId);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
