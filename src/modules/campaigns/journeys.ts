import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  accounts, campaignExperiments, campaignJourneys, campaigns, contacts, journeyRuns,
  JOURNEY_NODE_TYPES, serviceOfferings, type JourneyNode,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { blocked, conflict, invalid, notFound } from "@/lib/errors";
import { campaignPlannerAgent } from "@/modules/agents/definitions";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { isSuppressed } from "@/modules/governance/suppression";
import { llm } from "@/modules/integrations/llm";

export const plannerInput = z.object({
  serviceOfferingId: z.uuid(),
  markets: z.array(z.string().trim().toUpperCase().length(2)).min(1).max(20),
  personas: z.array(z.string().trim().min(1).max(80)).min(1).max(10),
  objective: z.string().trim().min(10).max(600),
});

export async function proposeCampaignPlan(ctx: Ctx, input: z.infer<typeof plannerInput>) {
  authorize(ctx, "campaign:write");
  const service = await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select({ name: serviceOfferings.name }).from(serviceOfferings)
      .where(and(eq(serviceOfferings.organizationId, ctx.organizationId), eq(serviceOfferings.id, input.serviceOfferingId)));
    if (!row) throw notFound("Service offering");
    return row;
  });
  const payload = { serviceName: service.name, markets: input.markets, personas: input.personas, objective: input.objective };
  const result = await llm().generate({
    system: campaignPlannerAgent.system,
    data: payload,
    schema: campaignPlannerAgent.output,
    maxTokens: campaignPlannerAgent.maxTokens,
    timeoutMs: campaignPlannerAgent.timeoutMs,
    offline: () => campaignPlannerAgent.offline(payload),
  });
  return result.output;
}

export const journeyNodeSchema = z.object({
  id: z.string().min(1).max(50),
  type: z.enum(JOURNEY_NODE_TYPES),
  label: z.string().trim().min(2).max(120),
  config: z.record(z.string(), z.unknown()).default({}),
  nextNodeId: z.string().nullable().optional(),
  branchFalseNodeId: z.string().nullable().optional(),
});

export const journeyInput = z.object({
  name: z.string().trim().min(3).max(150),
  campaignId: z.uuid().optional(),
  triggerType: z.enum(["signal", "form_submission", "campaign_enrollment", "reply", "schedule"]).default("campaign_enrollment"),
  testMode: z.boolean().default(true),
  nodes: z.array(journeyNodeSchema).min(2).max(30),
});

export function validateJourneyGraph(nodes: JourneyNode[]) {
  const triggers = nodes.filter((n) => n.type === "trigger");
  const exits = nodes.filter((n) => n.type === "exit");
  if (triggers.length !== 1) throw invalid("A journey must define exactly one trigger node.");
  if (!exits.length) throw invalid("A journey must include at least one exit/stop condition node.");
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length) throw invalid("Journey node ids must be unique.");
  for (const n of nodes) {
    if (n.nextNodeId && !ids.has(n.nextNodeId)) throw invalid(`Node "${n.id}" points to unknown nextNodeId "${n.nextNodeId}".`);
    if (n.branchFalseNodeId && !ids.has(n.branchFalseNodeId)) throw invalid(`Node "${n.id}" points to unknown branchFalseNodeId "${n.branchFalseNodeId}".`);
  }
}

export async function saveJourney(ctx: Ctx, input: z.infer<typeof journeyInput>, journeyId?: string) {
  authorize(ctx, "campaign:write");
  validateJourneyGraph(input.nodes);
  return withTenant(ctx.organizationId, async (tx) => {
    if (input.campaignId) {
      const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.organizationId, ctx.organizationId), eq(campaigns.id, input.campaignId)));
      if (!c) throw notFound("Campaign");
    }
    if (journeyId) {
      const [row] = await tx.update(campaignJourneys).set({
        name: input.name,
        campaignId: input.campaignId ?? null,
        triggerType: input.triggerType,
        testMode: input.testMode,
        nodes: input.nodes,
        status: "draft",
      }).where(and(eq(campaignJourneys.organizationId, ctx.organizationId), eq(campaignJourneys.id, journeyId))).returning();
      if (!row) throw notFound("Journey");
      await audit(tx, ctx, { action: "journey.updated", objectType: "campaign_journey", objectId: journeyId });
      return row;
    }
    const [row] = await tx.insert(campaignJourneys).values({
      organizationId: ctx.organizationId,
      campaignId: input.campaignId ?? null,
      name: input.name,
      triggerType: input.triggerType,
      testMode: input.testMode,
      nodes: input.nodes,
      createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, { action: "journey.created", objectType: "campaign_journey", objectId: row!.id });
    return row!;
  });
}

export async function setJourneyStatus(ctx: Ctx, journeyId: string, status: "active" | "paused"): Promise<void> {
  authorize(ctx, status === "active" ? "campaign:activate" : "campaign:pause");
  await withTenant(ctx.organizationId, async (tx) => {
    const [journey] = await tx.select().from(campaignJourneys).where(and(eq(campaignJourneys.organizationId, ctx.organizationId), eq(campaignJourneys.id, journeyId))).for("update");
    if (!journey) throw notFound("Journey");
    if (status === "active" && !journey.testMode) {
      if (!journey.campaignId) throw blocked("Live journeys require a linked approved campaign or testMode=true.");
      const [camp] = await tx.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, journey.campaignId));
      if (!camp || !["approved", "active"].includes(camp.status)) throw blocked("Linked campaign must be approved or active before activating a live journey.");
    }
    await tx.update(campaignJourneys).set({ status }).where(eq(campaignJourneys.id, journeyId));
    await audit(tx, ctx, { action: `journey.${status}`, objectType: "campaign_journey", objectId: journeyId });
  });
}

export async function simulateJourneyRun(ctx: Ctx, journeyId: string, accountId: string, contactId?: string) {
  authorize(ctx, "campaign:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [journey] = await tx.select().from(campaignJourneys).where(and(eq(campaignJourneys.organizationId, ctx.organizationId), eq(campaignJourneys.id, journeyId)));
    if (!journey) throw notFound("Journey");
    const [account] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!account) throw notFound("Account");
    const contact = contactId
      ? (await tx.select().from(contacts).where(and(eq(contacts.organizationId, ctx.organizationId), eq(contacts.id, contactId), isNull(contacts.deletedAt))))[0]
      : undefined;

    const suppressed = contact ? await isSuppressed(tx, ctx.organizationId, contact) : false;
    const byId = new Map(journey.nodes.map((n) => [n.id, n]));
    let current: JourneyNode | undefined = journey.nodes.find((n) => n.type === "trigger");
    const visited = new Set<string>();
    const stepLog: { nodeId: string; type: string; outcome: string; at: string }[] = [];

    while (current && !visited.has(current.id) && stepLog.length < 25) {
      visited.add(current.id);
      const at = new Date().toISOString();
      if (current.type === "exit") {
        stepLog.push({ nodeId: current.id, type: current.type, outcome: "exited_cleanly", at });
        break;
      }
      if (current.type === "email" && suppressed) {
        stepLog.push({ nodeId: current.id, type: current.type, outcome: "blocked_suppressed", at });
        break;
      }
      if (current.type === "condition") {
        const expectedCountry = current.config.countryCode as string | undefined;
        const pass = !expectedCountry || account.countryCode === expectedCountry;
        stepLog.push({ nodeId: current.id, type: current.type, outcome: pass ? "branch_true" : "branch_false", at });
        const nextId = pass ? current.nextNodeId : (current.branchFalseNodeId ?? current.nextNodeId);
        current = nextId ? byId.get(nextId) : undefined;
        continue;
      }
      stepLog.push({
        nodeId: current.id,
        type: current.type,
        outcome: current.type === "email" ? "simulated_email_preview" : current.type === "human_approval" ? "approval_gate_checked" : "executed_test_mode",
        at,
      });
      current = current.nextNodeId ? byId.get(current.nextNodeId) : undefined;
    }

    const [run] = await tx.insert(journeyRuns).values({
      organizationId: ctx.organizationId,
      journeyId,
      accountId,
      contactId: contact?.id ?? null,
      currentNodeId: stepLog.at(-1)?.nodeId ?? null,
      status: suppressed ? "exited" : "completed",
      testMode: true,
      stepLog,
      finishedAt: new Date(),
    }).returning();
    await audit(tx, ctx, { action: "journey.simulated", objectType: "campaign_journey", objectId: journeyId, details: { steps: stepLog.length, suppressed } });
    return run!;
  });
}

export async function listJourneys(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const journeys = await tx.select().from(campaignJourneys).where(eq(campaignJourneys.organizationId, ctx.organizationId)).orderBy(desc(campaignJourneys.updatedAt)).limit(50);
    const runs = await tx.select().from(journeyRuns).where(eq(journeyRuns.organizationId, ctx.organizationId)).orderBy(desc(journeyRuns.startedAt)).limit(50);
    return { journeys, runs };
  });
}

export const experimentInput = z.object({
  campaignId: z.uuid(),
  name: z.string().trim().min(3).max(120),
  hypothesis: z.string().trim().min(10).max(500),
  primaryKpi: z.enum(["positive_reply_rate", "meeting_rate", "reply_rate"]).default("positive_reply_rate"),
  variantAId: z.uuid(),
  variantBId: z.uuid(),
  splitPercentA: z.coerce.number().int().min(10).max(90).default(50),
});

export async function createExperiment(ctx: Ctx, input: z.infer<typeof experimentInput>) {
  authorize(ctx, "campaign:write");
  if (input.variantAId === input.variantBId) throw invalid("Choose two different content assets for Variant A and Variant B.");
  return withTenant(ctx.organizationId, async (tx) => {
    const [camp] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.organizationId, ctx.organizationId), eq(campaigns.id, input.campaignId)));
    if (!camp) throw notFound("Campaign");
    const [row] = await tx.insert(campaignExperiments).values({
      organizationId: ctx.organizationId,
      campaignId: input.campaignId,
      name: input.name,
      hypothesis: input.hypothesis,
      primaryKpi: input.primaryKpi,
      status: "running",
      variants: [
        { key: "A", label: "Control (A)", contentAssetId: input.variantAId, splitPercent: input.splitPercentA, sends: 0, positiveReplies: 0 },
        { key: "B", label: "Challenger (B)", contentAssetId: input.variantBId, splitPercent: 100 - input.splitPercentA, sends: 0, positiveReplies: 0 },
      ],
      createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, { action: "experiment.created", objectType: "campaign_experiment", objectId: row!.id });
    return row!;
  });
}

export async function listExperiments(ctx: Ctx, campaignId?: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ experiment: campaignExperiments, campaignName: campaigns.name }).from(campaignExperiments)
      .innerJoin(campaigns, eq(campaigns.id, campaignExperiments.campaignId))
      .where(and(eq(campaignExperiments.organizationId, ctx.organizationId), campaignId ? eq(campaignExperiments.campaignId, campaignId) : undefined))
      .orderBy(desc(campaignExperiments.createdAt)).limit(50));
}

export async function concludeExperiment(ctx: Ctx, id: string, winnerVariant: "A" | "B" | "inconclusive", reason: string): Promise<void> {
  authorize(ctx, "campaign:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [exp] = await tx.select().from(campaignExperiments).where(and(eq(campaignExperiments.organizationId, ctx.organizationId), eq(campaignExperiments.id, id))).for("update");
    if (!exp) throw notFound("Experiment");
    if (exp.status === "concluded") throw conflict("Experiment is already concluded.");
    await tx.update(campaignExperiments).set({ status: "concluded", winnerVariant }).where(eq(campaignExperiments.id, id));
    await audit(tx, ctx, { action: "experiment.concluded", objectType: "campaign_experiment", objectId: id, reason, details: { winnerVariant } });
  });
}
