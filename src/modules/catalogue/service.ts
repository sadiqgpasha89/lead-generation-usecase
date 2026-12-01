import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { knowledgeAssets, serviceOfferings, serviceOfferingVersions, type Claim } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { randomToken } from "@/lib/crypto";
import { conflict, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { indexKnowledgeAsset } from "@/modules/knowledge/rag";

const list = z.array(z.string().trim().min(1).max(200)).max(40).default([]);
export const serviceInput = z.object({
  code: z.string().trim().regex(/^[a-z0-9_-]{2,40}$/, "Use lower-case letters, digits, - or _"),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).default(""),
  valuePropositions: list, industries: list, personas: list, geographies: list, restrictions: list,
  claims: z.array(z.string().trim().min(5).max(400)).max(40).default([]),
  prohibitedClaims: list,
});
export type ServiceInput = z.infer<typeof serviceInput>;

export async function listServices(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) => tx.select().from(serviceOfferings).where(eq(serviceOfferings.organizationId, ctx.organizationId)).orderBy(asc(serviceOfferings.name)));
}

export async function currentServiceVersion(tx: Tx, organizationId: string, serviceId: string) {
  const [row] = await tx.select({ service: serviceOfferings, version: serviceOfferingVersions }).from(serviceOfferings)
    .innerJoin(serviceOfferingVersions, and(eq(serviceOfferingVersions.serviceOfferingId, serviceOfferings.id), eq(serviceOfferingVersions.version, serviceOfferings.currentVersion)))
    .where(and(eq(serviceOfferings.organizationId, organizationId), eq(serviceOfferings.id, serviceId)));
  if (!row) throw notFound("Service");
  return row;
}

const toRows = (input: ServiceInput) => ({
  config: { valuePropositions: input.valuePropositions, industries: input.industries, personas: input.personas, geographies: input.geographies, restrictions: input.restrictions, validationStatus: "draft_requires_kan_owner_validation" },
  claims: input.claims.map((text): Claim => ({ id: `claim_${randomToken(6)}`, text })),
});

/** Creates a service, or a new draft version of an existing one. Claims are unapproved until an owner approves the version. */
export async function saveService(ctx: Ctx, input: ServiceInput, serviceId?: string): Promise<{ id: string }> {
  authorize(ctx, "catalogue:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const { config, claims } = toRows(input);
    let id = serviceId;
    let version = 1;
    if (id) {
      const current = await currentServiceVersion(tx, ctx.organizationId, id);
      version = current.service.currentVersion + 1;
      await tx.update(serviceOfferings).set({ name: input.name, description: input.description, config, currentVersion: version, status: "draft" }).where(eq(serviceOfferings.id, id));
    } else {
      const [row] = await tx.insert(serviceOfferings).values({ organizationId: ctx.organizationId, code: input.code, name: input.name, description: input.description, config, createdBy: ctx.userId })
        .onConflictDoNothing().returning({ id: serviceOfferings.id });
      if (!row) throw conflict("A service with this code already exists.");
      id = row.id;
    }
    await tx.insert(serviceOfferingVersions).values({ organizationId: ctx.organizationId, serviceOfferingId: id, version, description: input.description, approvedClaims: claims, prohibitedClaims: input.prohibitedClaims, config, createdBy: ctx.userId });
    await audit(tx, ctx, { action: "service.saved", objectType: "service_offering", objectId: id, details: { version } });
    return { id };
  });
}

export async function approveService(ctx: Ctx, serviceId: string): Promise<void> {
  authorize(ctx, "knowledge:approve");
  await withTenant(ctx.organizationId, async (tx) => {
    const { version } = await currentServiceVersion(tx, ctx.organizationId, serviceId);
    await tx.update(serviceOfferingVersions).set({ approvedBy: ctx.userId, approvedAt: new Date() }).where(eq(serviceOfferingVersions.id, version.id));
    await tx.update(serviceOfferings).set({ status: "active" }).where(eq(serviceOfferings.id, serviceId));
    await audit(tx, ctx, { action: "service.approved", objectType: "service_offering", objectId: serviceId, details: { version: version.version } });
  });
}

export async function archiveService(ctx: Ctx, serviceId: string): Promise<void> {
  authorize(ctx, "catalogue:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(serviceOfferings).set({ status: "archived" }).where(and(eq(serviceOfferings.organizationId, ctx.organizationId), eq(serviceOfferings.id, serviceId))).returning({ id: serviceOfferings.id });
    if (!rows.length) throw notFound("Service");
    await audit(tx, ctx, { action: "service.archived", objectType: "service_offering", objectId: serviceId });
  });
}

export async function serviceCatalogue(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ service: serviceOfferings, version: serviceOfferingVersions }).from(serviceOfferings)
      .innerJoin(serviceOfferingVersions, and(eq(serviceOfferingVersions.serviceOfferingId, serviceOfferings.id), eq(serviceOfferingVersions.version, serviceOfferings.currentVersion)))
      .where(eq(serviceOfferings.organizationId, ctx.organizationId)).orderBy(asc(serviceOfferings.name)));
}

export const knowledgeInput = z.object({
  title: z.string().trim().min(3).max(200),
  assetType: z.enum(["capability", "proof_point", "brand_voice", "policy", "case_study", "playbook", "faq", "objection_handling", "pricing_guidance"]),
  serviceOfferingId: z.uuid().optional(),
  industry: z.string().trim().max(100).optional(),
  accessLevel: z.enum(["workspace", "restricted"]).default("workspace"),
  expiresAt: z.coerce.date().optional(),
  body: z.string().trim().min(10).max(20_000),
  sourceUrl: z.url({ protocol: /^https?$/ }).optional(),
});

export async function listKnowledge(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ asset: knowledgeAssets, serviceName: serviceOfferings.name }).from(knowledgeAssets)
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, knowledgeAssets.serviceOfferingId))
      .where(eq(knowledgeAssets.organizationId, ctx.organizationId)).orderBy(desc(knowledgeAssets.updatedAt)).limit(200));
}

export async function createKnowledge(ctx: Ctx, rawInput: z.input<typeof knowledgeInput>): Promise<{ id: string }> {
  authorize(ctx, "content:write");
  const input = knowledgeInput.parse(rawInput);
  return withTenant(ctx.organizationId, async (tx) => {
    if (input.serviceOfferingId) await currentServiceVersion(tx, ctx.organizationId, input.serviceOfferingId);
    const [row] = await tx.insert(knowledgeAssets).values({ ...input, organizationId: ctx.organizationId, createdBy: ctx.userId }).returning();
    const chunks = await indexKnowledgeAsset(tx, ctx.organizationId, row!);
    await audit(tx, ctx, { action: "knowledge.created", objectType: "knowledge_asset", objectId: row!.id, details: { chunks } });
    return { id: row!.id };
  });
}

export async function approveKnowledge(ctx: Ctx, assetId: string): Promise<void> {
  authorize(ctx, "knowledge:approve");
  await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.update(knowledgeAssets).set({ status: "approved", approvedBy: ctx.userId, approvedAt: new Date() })
      .where(and(eq(knowledgeAssets.organizationId, ctx.organizationId), eq(knowledgeAssets.id, assetId))).returning();
    if (!row) throw notFound("Knowledge asset");
    await indexKnowledgeAsset(tx, ctx.organizationId, row);
    await audit(tx, ctx, { action: "knowledge.approved", objectType: "knowledge_asset", objectId: assetId });
  });
}
