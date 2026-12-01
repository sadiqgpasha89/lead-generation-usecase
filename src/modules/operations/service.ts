import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { agentRuns, deadLetterJobs, operationalAlerts, outreachMessages } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { currentCorrelationId } from "@/lib/correlation";
import { conflict, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";

export type AlertSeverity = "info" | "warning" | "critical";
export type AlertCategory = "provider_outage" | "workflow_failure" | "bounce_spike" | "budget_exhausted" | "unauthorized_outbound" | "security";

export async function raiseAlert(
  organizationId: string,
  input: {
    severity: AlertSeverity;
    category: AlertCategory;
    title: string;
    message: string;
    objectType?: string;
    objectId?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ id: string }> {
  const correlationId = currentCorrelationId();
  const row = await withTenant(organizationId, async (tx) => {
    const [inserted] = await tx.insert(operationalAlerts).values({
      organizationId,
      severity: input.severity,
      category: input.category,
      title: input.title.slice(0, 200),
      message: input.message.slice(0, 1000),
      correlationId,
      objectType: input.objectType,
      objectId: input.objectId,
      metadata: input.metadata ?? {},
    }).returning({ id: operationalAlerts.id });
    return inserted!;
  });
  log[input.severity === "critical" ? "error" : "warn"]("operational alert raised", {
    alertId: row.id, organizationId, category: input.category, severity: input.severity, title: input.title,
  });
  return row;
}

export async function listAlerts(ctx: Ctx, status?: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select().from(operationalAlerts)
      .where(and(eq(operationalAlerts.organizationId, ctx.organizationId), status ? eq(operationalAlerts.status, status) : undefined))
      .orderBy(desc(operationalAlerts.createdAt)).limit(100));
}

export async function acknowledgeAlert(ctx: Ctx, id: string, reason?: string): Promise<void> {
  authorize(ctx, "agent:run");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(operationalAlerts)
      .set({ status: "acknowledged", acknowledgedBy: ctx.userId, acknowledgedAt: new Date() })
      .where(and(eq(operationalAlerts.organizationId, ctx.organizationId), eq(operationalAlerts.id, id), eq(operationalAlerts.status, "open")))
      .returning({ id: operationalAlerts.id });
    if (!rows.length) throw notFound("Open alert");
    await audit(tx, ctx, { action: "alert.acknowledged", objectType: "operational_alert", objectId: id, reason });
  });
}

export async function resolveAlert(ctx: Ctx, id: string, reason?: string): Promise<void> {
  authorize(ctx, "agent:run");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(operationalAlerts)
      .set({ status: "resolved", resolvedAt: new Date(), acknowledgedBy: sql`coalesce(${operationalAlerts.acknowledgedBy}, ${ctx.userId}::uuid)`, acknowledgedAt: sql`coalesce(${operationalAlerts.acknowledgedAt}, now())` })
      .where(and(eq(operationalAlerts.organizationId, ctx.organizationId), eq(operationalAlerts.id, id)))
      .returning({ id: operationalAlerts.id });
    if (!rows.length) throw notFound("Alert");
    await audit(tx, ctx, { action: "alert.resolved", objectType: "operational_alert", objectId: id, reason });
  });
}

export async function recordDeadLetter(
  organizationId: string,
  input: {
    jobType: "workflow" | "webhook" | "outreach";
    jobKey: string;
    payload: Record<string, unknown>;
    errorCode: string;
    errorMessage: string;
  },
): Promise<{ id: string }> {
  const correlationId = currentCorrelationId();
  return withTenant(organizationId, async (tx) => {
    const [row] = await tx.insert(deadLetterJobs).values({
      organizationId,
      jobType: input.jobType,
      jobKey: input.jobKey,
      payload: input.payload,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage.slice(0, 500),
      correlationId,
      status: "pending",
    }).onConflictDoUpdate({
      target: [deadLetterJobs.organizationId, deadLetterJobs.jobType, deadLetterJobs.jobKey],
      set: {
        errorCode: input.errorCode,
        errorMessage: input.errorMessage.slice(0, 500),
        correlationId,
        status: "pending",
        attempts: sql`${deadLetterJobs.attempts} + 1`,
      },
    }).returning({ id: deadLetterJobs.id });
    return row!;
  });
}

export async function listDeadLetters(ctx: Ctx, status?: string) {
  authorize(ctx, "agent:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select().from(deadLetterJobs)
      .where(and(eq(deadLetterJobs.organizationId, ctx.organizationId), status ? eq(deadLetterJobs.status, status) : undefined))
      .orderBy(desc(deadLetterJobs.createdAt)).limit(100));
}

export async function replayDeadLetter(ctx: Ctx, id: string): Promise<{ status: string; targetId?: string }> {
  authorize(ctx, "agent:run");
  const dlq = await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select().from(deadLetterJobs)
      .where(and(eq(deadLetterJobs.organizationId, ctx.organizationId), eq(deadLetterJobs.id, id))).for("update");
    if (!row) throw notFound("Dead-letter job");
    if (row.status !== "pending") throw conflict("Only pending dead-letter jobs can be replayed.");
    await tx.update(deadLetterJobs).set({ status: "replayed", replayedBy: ctx.userId, replayedAt: new Date() }).where(eq(deadLetterJobs.id, id));
    await audit(tx, ctx, { action: "dead_letter.replayed", objectType: "dead_letter_job", objectId: id, details: { jobType: row.jobType, jobKey: row.jobKey } });
    return row;
  });

  try {
    if (dlq.jobType === "workflow") {
      const runId = (dlq.payload as { runId?: string }).runId;
      if (runId) {
        const [run] = await withTenant(ctx.organizationId, (tx) => tx.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId)));
        if (run?.status === "failed") {
          const { retryRun } = await import("@/workflows/jobs");
          await retryRun(ctx, runId);
        }
        return { status: "replayed", targetId: runId };
      }
    } else if (dlq.jobType === "outreach") {
      const messageId = (dlq.payload as { messageId?: string }).messageId;
      if (messageId) {
        // The message re-enters the queue; eligibility, suppression and approval are still re-checked at dispatch.
        await withTenant(ctx.organizationId, async (tx) => {
          await tx.update(outreachMessages).set({ status: "queued", failureCode: null, failureSafeMessage: null, scheduledAt: new Date(), attempts: 0 })
            .where(and(eq(outreachMessages.organizationId, ctx.organizationId), eq(outreachMessages.id, messageId), eq(outreachMessages.status, "failed")));
        });
        return { status: "replayed", targetId: messageId };
      }
    }
    return { status: "replayed" };
  } catch (error) {
    // A replay that did not happen must not leave the job looking handled.
    await withTenant(ctx.organizationId, (tx) => tx.update(deadLetterJobs).set({ status: "pending", replayedBy: null, replayedAt: null }).where(eq(deadLetterJobs.id, id)).then(() => undefined));
    throw error;
  }
}

export const dismissDlqInput = z.object({ reason: z.string().trim().min(3).max(500) });

export async function dismissDeadLetter(ctx: Ctx, id: string, reason: string): Promise<void> {
  authorize(ctx, "agent:run");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(deadLetterJobs).set({ status: "dismissed", replayedBy: ctx.userId, replayedAt: new Date() })
      .where(and(eq(deadLetterJobs.organizationId, ctx.organizationId), eq(deadLetterJobs.id, id), eq(deadLetterJobs.status, "pending")))
      .returning({ id: deadLetterJobs.id });
    if (!rows.length) throw notFound("Pending dead-letter job");
    await audit(tx, ctx, { action: "dead_letter.dismissed", objectType: "dead_letter_job", objectId: id, reason });
  });
}
