import { and, eq, inArray } from "drizzle-orm";
import { accounts, agentRuns, replies } from "@/db/schema";
import type { z } from "zod";
import { withTenant } from "@/db/tenant";
import { conflict, invalid, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { generateInput, generationContext, type GenerateInput } from "@/modules/content/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { createDiscoveryRun, type discoveryRunInput } from "@/modules/discovery/service";
import { getIcp } from "@/modules/icp/service";
import { launch, startRun, type Job } from "./launch";

/* Authorised entry points that turn a user request into a durable job. */

const minute = (): string => new Date().toISOString().slice(0, 16);

export async function requestResearch(ctx: Ctx, accountId: string) {
  authorize(ctx, "agent:run");
  const existing = await withTenant(ctx.organizationId, async (tx) => {
    const [a] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, accountId)));
    if (!a) throw notFound("Account");
    const [run] = await tx.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.organizationId, ctx.organizationId), eq(agentRuns.parentObjectId, accountId), eq(agentRuns.workflowName, "researchAccount"), inArray(agentRuns.status, ["queued", "running"])));
    return run;
  });
  if (existing) return { runId: existing.id, created: false };
  return launch(ctx.organizationId, { name: "researchAccount", args: [accountId] }, { idempotencyKey: `research:${accountId}:${minute()}`, initiatedBy: ctx.userId, parentObjectType: "account", parentObjectId: accountId, inputSummary: { accountId } });
}

export async function requestDiscovery(ctx: Ctx, icpProfileId: string) {
  authorize(ctx, "agent:run");
  const { current, profile } = await getIcp(ctx, icpProfileId);
  if (profile.status !== "active") throw invalid("Activate the ICP before discovering accounts.");
  return launch(ctx.organizationId, { name: "discoverAccounts", args: [current.id] }, { idempotencyKey: `discover:${current.id}:${minute()}`, initiatedBy: ctx.userId, parentObjectType: "icp_profile", parentObjectId: icpProfileId, inputSummary: { icpVersionId: current.id } });
}

/** Queues a discovery search as a durable workflow. Returns the queued run at once; clients poll it for progress. */
export async function requestDiscoveryRun(ctx: Ctx, input: z.infer<typeof discoveryRunInput>) {
  const run = await createDiscoveryRun(ctx, input);
  await launch(ctx.organizationId, { name: "discoveryRun", args: [run.id, input.autoImport, ctx.userId] },
    { idempotencyKey: `discovery-run:${run.id}`, initiatedBy: ctx.userId, parentObjectType: "discovery_run", parentObjectId: run.id, inputSummary: { discoveryRunId: run.id, autoImport: input.autoImport } });
  return run;
}

export async function requestContent(ctx: Ctx, input: GenerateInput) {
  authorize(ctx, "content:write");
  await generationContext(ctx.organizationId, input.serviceOfferingId); // fail fast if claims are not approved
  return launch(ctx.organizationId, { name: "generateContent", args: [ctx.userId, input] }, { idempotencyKey: `content:${input.serviceOfferingId}:${input.step}:${input.title}:${minute()}`, initiatedBy: ctx.userId, parentObjectType: "service_offering", parentObjectId: input.serviceOfferingId, inputSummary: { ...input } });
}

export async function requestClassification(organizationId: string, replyId: string) {
  return launch(organizationId, { name: "classifyReply", args: [replyId] }, { idempotencyKey: `classify:${replyId}`, parentObjectType: "reply", parentObjectId: replyId, inputSummary: { replyId } });
}

export async function requestHandoff(ctx: Ctx, replyId: string) {
  authorize(ctx, "reply:review");
  await withTenant(ctx.organizationId, async (tx) => {
    const [r] = await tx.select({ id: replies.id }).from(replies).where(and(eq(replies.organizationId, ctx.organizationId), eq(replies.id, replyId)));
    if (!r) throw notFound("Reply");
  });
  return launch(ctx.organizationId, { name: "salesHandoff", args: [replyId] }, { idempotencyKey: `handoff:${replyId}`, initiatedBy: ctx.userId, parentObjectType: "reply", parentObjectId: replyId, inputSummary: { replyId } });
}

/** Re-runs a failed run under the same id. Every step is idempotent, so completed effects are not repeated. */
export async function retryRun(ctx: Ctx, runId: string): Promise<{ runId: string }> {
  authorize(ctx, "agent:run");
  const run = await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select().from(agentRuns).where(and(eq(agentRuns.organizationId, ctx.organizationId), eq(agentRuns.id, runId))).for("update");
    if (!row) throw notFound("Run");
    if (row.status !== "failed") throw conflict("Only failed runs can be retried.");
    await tx.update(agentRuns).set({ status: "queued", attempt: row.attempt + 1 }).where(eq(agentRuns.id, runId));
    await audit(tx, ctx, { action: "agent_run.retried", objectType: "agent_run", objectId: runId });
    return row;
  });
  const i = run.inputSummary as Record<string, string>;
  const jobs: Record<string, () => Job> = {
    researchAccount: () => ({ name: "researchAccount", args: [i.accountId!] }),
    discoverAccounts: () => ({ name: "discoverAccounts", args: [i.icpVersionId!] }),
    classifyReply: () => ({ name: "classifyReply", args: [i.replyId!] }),
    discoveryRun: () => ({ name: "discoveryRun", args: [i.discoveryRunId!, Boolean(i.autoImport), run.initiatedBy] }),
    salesHandoff: () => ({ name: "salesHandoff", args: [i.replyId!] }),
    generateContent: () => ({ name: "generateContent", args: [run.initiatedBy ?? ctx.userId, generateInput.parse(i)] }),
  };
  const job = jobs[run.workflowName];
  if (!job) throw conflict("This run cannot be retried.");
  await startRun(ctx.organizationId, runId, job());
  return { runId };
}
