import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { accounts, icpProfiles, icpVersions, serviceOfferings } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { conflict, invalid, notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS, DEFAULT_WEIGHTS_V2, thresholdsAreValid, weightsAreValid, weightsV2AreValid } from "@/modules/scoring/engine";

const list = z.array(z.string().trim().min(1).max(120)).max(40).default([]);
const points = z.coerce.number().int().min(0).max(100);
export const weightsSchema = z.object({ serviceFit: points, industryFit: points, buyingSignals: points, personaFit: points, dataConfidence: points, engagement: points })
  .refine(weightsAreValid, "Score weights must total 100.");
export const weightsV2Schema = z.object({
  icpFit: points, serviceFit: points, signalStrength: points, signalFreshness: points,
  personaFit: points, engagement: points, dataConfidence: points, timingReadiness: points,
}).refine(weightsV2AreValid, "8-dimension score weights must total 100.");
export const thresholdsSchema = z.object({ priority: points, qualified: points, nurture: points })
  .refine(thresholdsAreValid, "Thresholds must satisfy 1 <= nurture < qualified < priority <= 100.");
export const scoringConfigSchema = z.object({
  weights: weightsV2Schema.default(DEFAULT_WEIGHTS_V2),
  thresholds: thresholdsSchema.default(DEFAULT_THRESHOLDS),
});

export const icpInput = z.object({
  name: z.string().trim().min(3).max(120),
  serviceOfferingId: z.uuid(),
  markets: z.array(z.string().trim().toUpperCase().length(2)).max(40).default([]),
  industries: list, employeeBands: list, personas: list, technologyIndicators: list, signalCategories: list, exclusions: list,
  scoringWeights: weightsSchema.default(DEFAULT_WEIGHTS),
  scoringConfig: scoringConfigSchema.optional(),
});
export type IcpInput = z.infer<typeof icpInput>;

/** Fields required before a profile can be activated or used by a campaign. */
export function missingIcpFields(v: { markets: string[]; industries: string[]; personas: string[]; signalCategories: string[] }): string[] {
  const missing: string[] = [];
  if (!v.markets.length) missing.push("markets");
  if (!v.industries.length) missing.push("industries");
  if (!v.personas.length) missing.push("personas");
  if (!v.signalCategories.length) missing.push("buying signals");
  return missing;
}

export async function listIcps(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ profile: icpProfiles, version: icpVersions, serviceName: serviceOfferings.name }).from(icpProfiles)
      .innerJoin(icpVersions, and(eq(icpVersions.icpProfileId, icpProfiles.id), eq(icpVersions.version, icpProfiles.currentVersion)))
      .innerJoin(serviceOfferings, eq(serviceOfferings.id, icpProfiles.serviceOfferingId))
      .where(eq(icpProfiles.organizationId, ctx.organizationId)).orderBy(asc(icpProfiles.name)));
}

/** Counts accounts already in the workspace that match the structural filters. It is not a market-size estimate. */
async function matchCount(tx: Tx, organizationId: string, v: { markets: string[]; industries: string[] }): Promise<number> {
  const rows = await tx.select({ c: accounts.countryCode, i: accounts.industry }).from(accounts).where(and(eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt)));
  return rows.filter((r) => r.c && r.i && v.markets.includes(r.c) && v.industries.includes(r.i)).length;
}

export async function getIcp(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const [profile] = await tx.select().from(icpProfiles).where(and(eq(icpProfiles.organizationId, ctx.organizationId), eq(icpProfiles.id, id)));
    if (!profile) throw notFound("ICP profile");
    const versions = await tx.select().from(icpVersions).where(and(eq(icpVersions.organizationId, ctx.organizationId), eq(icpVersions.icpProfileId, id))).orderBy(desc(icpVersions.version));
    const current = versions.find((v) => v.version === profile.currentVersion)!;
    return { profile, versions, current, missing: missingIcpFields(current), matchingAccounts: await matchCount(tx, ctx.organizationId, current) };
  });
}

/** Saving always creates a new immutable version. Campaigns keep referencing the version they were built with. */
export async function saveIcp(ctx: Ctx, input: IcpInput, profileId?: string): Promise<{ id: string; version: number }> {
  authorize(ctx, "icp:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [service] = await tx.select({ id: serviceOfferings.id }).from(serviceOfferings).where(and(eq(serviceOfferings.organizationId, ctx.organizationId), eq(serviceOfferings.id, input.serviceOfferingId)));
    if (!service) throw notFound("Service");
    const { name, serviceOfferingId, ...fields } = input;
    let id = profileId;
    let version = 1;
    if (id) {
      const [profile] = await tx.select().from(icpProfiles).where(and(eq(icpProfiles.organizationId, ctx.organizationId), eq(icpProfiles.id, id))).for("update");
      if (!profile) throw notFound("ICP profile");
      version = profile.currentVersion + 1;
      await tx.update(icpProfiles).set({ name, serviceOfferingId, currentVersion: version, status: "draft" }).where(eq(icpProfiles.id, id));
    } else {
      const [row] = await tx.insert(icpProfiles).values({ organizationId: ctx.organizationId, name, serviceOfferingId, createdBy: ctx.userId }).onConflictDoNothing().returning({ id: icpProfiles.id });
      if (!row) throw conflict("A profile with this name already exists for the service.");
      id = row.id;
    }
    await tx.insert(icpVersions).values({ ...fields, organizationId: ctx.organizationId, icpProfileId: id, version, createdBy: ctx.userId });
    await audit(tx, ctx, { action: "icp.version_saved", objectType: "icp_profile", objectId: id, details: { version } });
    return { id, version };
  });
}

export async function activateIcp(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "icp:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [profile] = await tx.select().from(icpProfiles).where(and(eq(icpProfiles.organizationId, ctx.organizationId), eq(icpProfiles.id, id))).for("update");
    if (!profile) throw notFound("ICP profile");
    const [version] = await tx.select().from(icpVersions).where(and(eq(icpVersions.icpProfileId, id), eq(icpVersions.version, profile.currentVersion)));
    const missing = missingIcpFields(version!);
    if (missing.length) throw invalid("Complete the profile before activating it.", missing);
    await tx.update(icpProfiles).set({ status: "active" }).where(eq(icpProfiles.id, id));
    await tx.update(icpVersions).set({ approvedBy: ctx.userId, approvedAt: new Date() }).where(eq(icpVersions.id, version!.id));
    await audit(tx, ctx, { action: "icp.activated", objectType: "icp_profile", objectId: id, details: { version: profile.currentVersion } });
  });
}
