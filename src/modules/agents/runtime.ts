import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { agentRuns, agentRunSteps, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { currentCorrelationId } from "@/lib/correlation";
import { randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { llm } from "@/modules/integrations/llm";
import { raiseAlert, recordDeadLetter } from "@/modules/operations/service";
import type { AgentDefinition } from "./definitions";

export type RunSpec = { workflowName: string; idempotencyKey: string; initiatedBy?: string; parentObjectType?: string; parentObjectId?: string; inputSummary?: Record<string, unknown> };

/** Returns the existing run when the same key is submitted twice. */
export async function createRun(organizationId: string, spec: RunSpec): Promise<{ id: string; created: boolean }> {
  const correlationId = currentCorrelationId();
  return withTenant(organizationId, async (tx) => {
    const [row] = await tx.insert(agentRuns).values({ ...spec, correlationId, organizationId, workflowVersion: "1", inputSummary: spec.inputSummary ?? {} }).onConflictDoNothing().returning({ id: agentRuns.id });
    if (row) return { id: row.id, created: true };
    const [existing] = await tx.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.organizationId, organizationId), eq(agentRuns.idempotencyKey, spec.idempotencyKey)));
    return { id: existing!.id, created: false };
  });
}

/** Moves a queued or failed run to running. Returns false when the run is finished or cancelled. */
export async function beginRun(organizationId: string, runId: string): Promise<boolean> {
  return withTenant(organizationId, async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(and(eq(agentRuns.organizationId, organizationId), eq(agentRuns.id, runId))).for("update");
    if (!run || run.status === "cancelled" || run.status === "succeeded") return false;
    await tx.update(agentRuns).set({ status: "running", startedAt: run.startedAt ?? new Date(), errorCode: null, errorSafeMessage: null, finishedAt: null }).where(eq(agentRuns.id, runId));
    return true;
  });
}

export async function finishRun(organizationId: string, runId: string, status: "succeeded" | "partial" | "failed", output: Record<string, unknown> = {}, error?: { code: string; message: string }): Promise<void> {
  const updated = await withTenant(organizationId, (tx) =>
    tx.update(agentRuns).set({ status, finishedAt: new Date(), outputSummary: output, errorCode: error?.code, errorSafeMessage: error?.message })
      .where(and(eq(agentRuns.organizationId, organizationId), eq(agentRuns.id, runId), eq(agentRuns.status, "running")))
      .returning({ id: agentRuns.id, workflowName: agentRuns.workflowName, idempotencyKey: agentRuns.idempotencyKey }));
  if (status === "failed" && updated.length) {
    const run = updated[0]!;
    await raiseAlert(organizationId, {
      severity: error?.code === "BUDGET_EXCEEDED" ? "critical" : "warning",
      category: error?.code === "BUDGET_EXCEEDED" ? "budget_exhausted" : "workflow_failure",
      title: `Workflow ${run.workflowName} failed`,
      message: error?.message ?? "Workflow run failed. Review and replay from operations or agent runs.",
      objectType: "agent_run",
      objectId: runId,
      metadata: { errorCode: error?.code ?? "UNKNOWN" },
    });
    await recordDeadLetter(organizationId, {
      jobType: "workflow",
      jobKey: run.idempotencyKey,
      payload: { runId, workflowName: run.workflowName },
      errorCode: error?.code ?? "UNKNOWN",
      errorMessage: error?.message ?? "Workflow run failed.",
    });
  }
}

export async function spendToday(organizationId: string): Promise<number> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  return withTenant(organizationId, async (tx) => {
    const [row] = await tx.select({ total: sql<number>`coalesce(sum(${agentRuns.estimatedCost}), 0)::float` }).from(agentRuns).where(and(eq(agentRuns.organizationId, organizationId), gte(agentRuns.createdAt, since)));
    return row?.total ?? 0;
  });
}

/**
 * Invokes one agent: validates input, enforces the budget, validates output and records the step.
 * A completed step is not re-recorded when a workflow replays. No database transaction is held during the model call.
 */
export async function runAgent<I, O>(organizationId: string, runId: string, stepKey: string, agent: AgentDefinition<I, O>, rawInput: I): Promise<O> {
  const input = agent.input.parse(rawInput);
  const provider = llm();
  const startedAt = new Date();
  const base = { organizationId, agentRunId: runId, stepKey, agentId: agent.id, provider: provider.name, model: provider.model, promptVersion: agent.promptVersion, startedAt };
  try {
    if (provider.name !== "mock" && (await spendToday(organizationId)) >= env().LLM_DAILY_BUDGET_USD) throw new AppError("BUDGET_EXCEEDED", "The daily AI budget has been reached.");
    const result = await provider.generate({ system: agent.system, data: input, schema: agent.output, maxTokens: agent.maxTokens, timeoutMs: agent.timeoutMs, offline: () => agent.offline(input) });
    const output = agent.output.parse(result.output);
    await withTenant(organizationId, async (tx) => {
      const done = { stepStatus: "succeeded", model: result.model, tokenUsage: result.usage, estimatedCost: result.costUsd, finishedAt: new Date(), errorCode: null, outputRedacted: { keys: Object.keys(output as object) } };
      await tx.insert(agentRunSteps).values({ ...base, ...done }).onConflictDoUpdate({ target: [agentRunSteps.agentRunId, agentRunSteps.stepKey], set: done });
      await tx.update(agentRuns).set({
        provider: result.provider, model: result.model, promptVersion: agent.promptVersion,
        estimatedCost: sql`${agentRuns.estimatedCost} + ${result.costUsd}`,
        tokenUsage: sql`jsonb_build_object('input', (${agentRuns.tokenUsage}->>'input')::int + ${result.usage.input}::int, 'output', (${agentRuns.tokenUsage}->>'output')::int + ${result.usage.output}::int)`,
      }).where(eq(agentRuns.id, runId));
    });
    return output;
  } catch (error) {
    const code = error instanceof AppError ? error.code : "PROVIDER_UNAVAILABLE";
    log.warn("agent step failed", { agentId: agent.id, agentRunId: runId, organizationId, errorCode: code });
    await withTenant(organizationId, (tx) =>
      tx.insert(agentRunSteps).values({ ...base, stepStatus: "failed", errorCode: code, finishedAt: new Date() })
        .onConflictDoUpdate({ target: [agentRunSteps.agentRunId, agentRunSteps.stepKey], set: { stepStatus: "failed", errorCode: code, finishedAt: new Date() } }).then(() => undefined));
    throw error instanceof AppError ? error : new AppError("PROVIDER_UNAVAILABLE", "The AI provider request failed.");
  }
}

export async function listRuns(ctx: Ctx, status?: string) {
  authorize(ctx, "agent:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select({ run: agentRuns, initiator: users.displayName }).from(agentRuns).leftJoin(users, eq(users.id, agentRuns.initiatedBy))
      .where(and(eq(agentRuns.organizationId, ctx.organizationId), status ? sql`${agentRuns.status}::text = ${status}` : undefined)).orderBy(desc(agentRuns.createdAt)).limit(100);
    return rows;
  });
}

export async function getRun(ctx: Ctx, id: string) {
  authorize(ctx, "agent:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(and(eq(agentRuns.organizationId, ctx.organizationId), eq(agentRuns.id, id)));
    if (!run) throw notFound("Run");
    const steps = await tx.select().from(agentRunSteps).where(and(eq(agentRunSteps.organizationId, ctx.organizationId), eq(agentRunSteps.agentRunId, id))).orderBy(asc(agentRunSteps.startedAt));
    return { run, steps };
  });
}

/** Cancellation stops future work; a step already in flight may still finish. */
export async function cancelRun(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "agent:run");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(agentRuns).set({ status: "cancelled", finishedAt: new Date() })
      .where(and(eq(agentRuns.organizationId, ctx.organizationId), eq(agentRuns.id, id), sql`${agentRuns.status} in ('queued','running','waiting_approval')`)).returning({ id: agentRuns.id });
    if (!rows.length) throw new AppError("CONFLICT", "Only queued or running work can be cancelled.");
    await audit(tx, ctx, { action: "agent_run.cancelled", objectType: "agent_run", objectId: id });
  });
}

/**
 * Runs a single agent call from a synchronous request (for example "translate this search") under the same controls as
 * workflow agents: a tracked run, the daily budget, cost and token accounting, and a recorded outcome.
 */
export async function runAgentTracked<I, O>(ctx: Ctx, workflowName: string, agent: AgentDefinition<I, O>, input: I): Promise<O> {
  const { id } = await createRun(ctx.organizationId, { workflowName, idempotencyKey: `${workflowName}:${randomToken(10)}`, initiatedBy: ctx.userId, inputSummary: { agent: agent.id } });
  await beginRun(ctx.organizationId, id);
  try {
    const output = await runAgent(ctx.organizationId, id, "run", agent, input);
    await finishRun(ctx.organizationId, id, "succeeded");
    return output;
  } catch (error) {
    const known = error instanceof AppError;
    await finishRun(ctx.organizationId, id, "failed", {}, { code: known ? error.code : "UNKNOWN", message: known ? error.message : "The agent call failed." });
    throw error;
  }
}
