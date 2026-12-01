import { eq } from "drizzle-orm";
import { agentRuns } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { log } from "@/lib/logger";
import { createRun, finishRun, type RunSpec } from "@/modules/agents/runtime";
import type { GenerateInput } from "@/modules/content/service";
import { processCampaign } from "@/modules/outreach/service";
import { classifyReplyWorkflow, discoverAccountsWorkflow, discoveryRunWorkflow, generateContentWorkflow, researchAccountWorkflow, salesHandoffWorkflow } from "./index";
import { outreachSequenceWorkflow } from "./outreach";

export type Job =
  | { name: "researchAccount"; args: [accountId: string] }
  | { name: "discoverAccounts"; args: [icpVersionId: string] }
  | { name: "generateContent"; args: [userId: string, input: GenerateInput] }
  | { name: "classifyReply"; args: [replyId: string] }
  | { name: "salesHandoff"; args: [replyId: string] }
  | { name: "discoveryRun"; args: [discoveryRunId: string, autoImport: boolean, userId: string | null] };

/**
 * Creates the tracked run and starts its durable workflow, returning immediately.
 * WORKFLOW_MODE=inline (tests and seeding) executes the same definitions synchronously.
 * Outside the workflow compiler the directives are no-ops, which is what makes inline mode possible.
 */
export async function launch(organizationId: string, job: Job, spec: Omit<RunSpec, "workflowName">): Promise<{ runId: string; created: boolean }> {
  const run = await createRun(organizationId, { ...spec, workflowName: job.name });
  if (!run.created) return { runId: run.id, created: false };
  await startRun(organizationId, run.id, job);
  return { runId: run.id, created: true };
}

export async function startRun(organizationId: string, runId: string, job: Job): Promise<void> {
  const call = <A extends unknown[]>(workflow: (...a: A) => Promise<unknown>, args: A) => async () => {
    if (env().WORKFLOW_MODE === "inline") {
      await workflow(...args).catch(() => undefined); // failure is recorded on the run
      return null;
    }
    const { start } = await import("workflow/api");
    const run = await start(workflow, args);
    // "await" (workflow tests) waits for completion; failures are recorded on the tracked run.
    if (env().WORKFLOW_MODE === "await") await run.returnValue.catch(() => undefined);
    return run.runId;
  };
  const starters = {
    researchAccount: () => call(researchAccountWorkflow, [organizationId, runId, ...(job.args as [string])]),
    discoverAccounts: () => call(discoverAccountsWorkflow, [organizationId, runId, ...(job.args as [string])]),
    generateContent: () => call(generateContentWorkflow, [organizationId, runId, ...(job.args as [string, GenerateInput])]),
    classifyReply: () => call(classifyReplyWorkflow, [organizationId, runId, ...(job.args as [string])]),
    discoveryRun: () => call(discoveryRunWorkflow, [organizationId, runId, ...(job.args as [string, boolean, string | null])]),
    salesHandoff: () => call(salesHandoffWorkflow, [organizationId, runId, ...(job.args as [string])]),
  };
  try {
    const workflowRunId = await starters[job.name]()();
    if (workflowRunId) await withTenant(organizationId, (tx) => tx.update(agentRuns).set({ workflowRunId }).where(eq(agentRuns.id, runId)).then(() => undefined));
  } catch (error) {
    log.error("workflow start failed", { organizationId, agentRunId: runId, errorName: (error as Error).name });
    await withTenant(organizationId, (tx) => tx.update(agentRuns).set({ status: "running" }).where(eq(agentRuns.id, runId)).then(() => undefined));
    await finishRun(organizationId, runId, "failed", {}, { code: "PROVIDER_UNAVAILABLE", message: "The background worker could not be started." });
    throw new AppError("PROVIDER_UNAVAILABLE", "The background worker could not be started.");
  }
}

export async function startOutreach(organizationId: string, campaignId: string): Promise<void> {
  if (env().WORKFLOW_MODE === "inline") {
    await processCampaign(organizationId, campaignId);
    return;
  }
  const { start } = await import("workflow/api");
  await start(outreachSequenceWorkflow, [organizationId, campaignId]);
}
