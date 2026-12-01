import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { contentAssets, contentRevisions, knowledgeAssets, serviceOfferings, users } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { blocked, invalid, notFound } from "@/lib/errors";
import { contentAgent } from "@/modules/agents/definitions";
import { runAgent } from "@/modules/agents/runtime";
import { audit } from "@/modules/audit/service";
import { invalidateCampaignsUsingContent } from "@/modules/campaigns/invalidate";
import { currentServiceVersion } from "@/modules/catalogue/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { searchKnowledgeBase } from "@/modules/knowledge/rag";
import { reviewContent } from "./qa";

export const generateInput = z.object({
  serviceOfferingId: z.uuid(), title: z.string().trim().min(3).max(150), persona: z.string().trim().min(2).max(100),
  tone: z.enum(["professional", "direct", "consultative"]).default("consultative"), cta: z.string().trim().min(5).max(250), step: z.coerce.number().int().min(1).max(5).default(1),
});
export type GenerateInput = z.infer<typeof generateInput>;

export async function generationContext(organizationId: string, serviceOfferingId: string) {
  return withTenant(organizationId, async (tx) => {
    const { service, version } = await currentServiceVersion(tx, organizationId, serviceOfferingId);
    if (!version.approvedAt) throw blocked("Approve the service description and claims before generating content.");
    const voice = await tx.select({ body: knowledgeAssets.body }).from(knowledgeAssets)
      .where(and(eq(knowledgeAssets.organizationId, organizationId), eq(knowledgeAssets.assetType, "brand_voice"), eq(knowledgeAssets.status, "approved"))).limit(3);
    return { service, version, brandVoice: voice.flatMap((v) => (v.body ? [v.body] : [])) };
  });
}

export async function generateDraft(organizationId: string, userId: string, runId: string, input: GenerateInput): Promise<{ assetId: string }> {
  const { service, version, brandVoice } = await generationContext(organizationId, input.serviceOfferingId);
  const kbHits = await searchKnowledgeBase(
    { organizationId, userId, role: "marketer", requestId: runId },
    { query: `${service.name} ${input.persona} ${input.title}`, serviceOfferingId: service.id, approvedOnly: true, limit: 3 },
  ).catch(() => []);
  const output = await runAgent(organizationId, runId, "draft", contentAgent, {
    serviceName: service.name, serviceDescription: version.description ?? "", persona: input.persona, tone: input.tone, cta: input.cta, step: input.step, claims: version.approvedClaims, brandVoice,
  });
  const qaResult = reviewContent({ ...output, approvedClaims: version.approvedClaims, prohibitedClaims: version.prohibitedClaims });
  return withTenant(organizationId, async (tx) => {
    const [asset] = await tx.insert(contentAssets).values({ organizationId, serviceOfferingId: service.id, contentType: "email", title: input.title, persona: input.persona, createdBy: userId }).returning({ id: contentAssets.id });
    await tx.insert(contentRevisions).values({
      organizationId, contentAssetId: asset!.id, version: 1, ...output, qaResult, promptVersion: contentAgent.promptVersion,
      modelMetadata: { runId, knowledgeSources: kbHits.map((k) => ({ assetId: k.assetId, title: k.title, version: k.version })) },
      createdBy: userId,
    });
    await audit(tx, { organizationId, userId }, { action: "content.generated", objectType: "content_asset", objectId: asset!.id, details: { runId, verdict: qaResult.verdict, kbCount: kbHits.length } });
    return { assetId: asset!.id };
  });
}

export async function currentRevision(tx: Tx, organizationId: string, assetId: string) {
  const [row] = await tx.select({ asset: contentAssets, revision: contentRevisions }).from(contentAssets)
    .innerJoin(contentRevisions, and(eq(contentRevisions.contentAssetId, contentAssets.id), eq(contentRevisions.version, contentAssets.currentVersion)))
    .where(and(eq(contentAssets.organizationId, organizationId), eq(contentAssets.id, assetId)));
  if (!row) throw notFound("Content");
  return row;
}

export const revisionInput = z.object({ subject: z.string().trim().min(3).max(150), body: z.string().trim().min(20).max(3000), claimIds: z.array(z.string()).max(20).default([]) });

/** Every edit is a new revision, is re-checked, loses approval and invalidates campaigns that use the asset. */
export async function saveRevision(ctx: Ctx, assetId: string, input: z.infer<typeof revisionInput>): Promise<{ version: number }> {
  authorize(ctx, "content:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const { asset } = await currentRevision(tx, ctx.organizationId, assetId);
    const { version: service } = await currentServiceVersion(tx, ctx.organizationId, asset.serviceOfferingId);
    const version = asset.currentVersion + 1;
    const qaResult = reviewContent({ ...input, approvedClaims: service.approvedClaims, prohibitedClaims: service.prohibitedClaims });
    await tx.insert(contentRevisions).values({ ...input, organizationId: ctx.organizationId, contentAssetId: assetId, version, qaResult, createdBy: ctx.userId });
    await tx.update(contentAssets).set({ currentVersion: version, status: "draft" }).where(eq(contentAssets.id, assetId));
    await invalidateCampaignsUsingContent(tx, ctx, assetId);
    await audit(tx, ctx, { action: "content.revised", objectType: "content_asset", objectId: assetId, details: { version, verdict: qaResult.verdict } });
    return { version };
  });
}

export async function approveContent(ctx: Ctx, assetId: string, reason?: string): Promise<void> {
  authorize(ctx, "content:approve");
  await withTenant(ctx.organizationId, async (tx) => {
    const { revision } = await currentRevision(tx, ctx.organizationId, assetId);
    if (revision.qaResult.verdict === "reject") throw blocked("Resolve the blocking QA flags before approval.", revision.qaResult.flags.filter((f) => f.severity === "block").map((f) => f.message));
    if (revision.qaResult.verdict === "revise" && !reason) throw invalid("Give a reason for approving content with review flags.");
    await tx.update(contentRevisions).set({ approvedBy: ctx.userId, approvedAt: new Date() }).where(eq(contentRevisions.id, revision.id));
    await tx.update(contentAssets).set({ status: "approved" }).where(eq(contentAssets.id, assetId));
    await audit(tx, ctx, { action: "content.approved", objectType: "content_asset", objectId: assetId, reason, details: { version: revision.version } });
  });
}

export async function listContent(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ asset: contentAssets, revision: contentRevisions, serviceName: serviceOfferings.name }).from(contentAssets)
      .innerJoin(contentRevisions, and(eq(contentRevisions.contentAssetId, contentAssets.id), eq(contentRevisions.version, contentAssets.currentVersion)))
      .innerJoin(serviceOfferings, eq(serviceOfferings.id, contentAssets.serviceOfferingId))
      .where(eq(contentAssets.organizationId, ctx.organizationId)).orderBy(desc(contentAssets.updatedAt)).limit(100));
}

export async function getContent(ctx: Ctx, assetId: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const { asset, revision } = await currentRevision(tx, ctx.organizationId, assetId);
    const { service, version } = await currentServiceVersion(tx, ctx.organizationId, asset.serviceOfferingId);
    const revisions = await tx.select().from(contentRevisions).where(and(eq(contentRevisions.organizationId, ctx.organizationId), eq(contentRevisions.contentAssetId, assetId))).orderBy(desc(contentRevisions.version));
    const ids = revisions.flatMap((r) => [r.createdBy, r.approvedBy]).filter((v): v is string => Boolean(v));
    const people = ids.length ? await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ids)) : [];
    return { asset, revision, revisions, serviceName: service.name, approvedClaims: version.approvedClaims, names: Object.fromEntries(people.map((p) => [p.id, p.name])) };
  });
}
