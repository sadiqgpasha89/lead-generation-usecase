import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { enrichmentAttempts, organizations } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AppError } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * Per-organization spend limits for contact enrichment and verification. Deterministic code enforces them before any provider call.
 * Spend is the sum of recorded attempt costs since 00:00 UTC, so it is auditable from the attempt log.
 */
export const DEFAULT_BUDGET = { perRunUsd: 1, dailyUsd: 20, autoReverify: false } as const;
export const MICRO = 1_000_000;
const utcDayStart = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export type Budget = { perRunUsd: number; dailyUsd: number; autoReverify: boolean };

export async function spentTodayMicro(organizationId: string, now = new Date()): Promise<number> {
  return withTenant(organizationId, async (tx) => {
    const [row] = await tx.select({ n: sql<number>`coalesce(sum(${enrichmentAttempts.costMicroUsd}), 0)::float` }).from(enrichmentAttempts)
      .where(and(eq(enrichmentAttempts.organizationId, organizationId), gte(enrichmentAttempts.startedAt, utcDayStart(now))));
    return row?.n ?? 0;
  });
}

export async function readBudget(organizationId: string): Promise<Budget> {
  const org = await withTenant(organizationId, (tx) => readSettings(tx, organizationId));
  return { ...DEFAULT_BUDGET, ...org.settings.enrichment };
}

export async function getBudget(ctx: Ctx) {
  authorize(ctx, "data:read");
  const budget = await readBudget(ctx.organizationId);
  const spent = await spentTodayMicro(ctx.organizationId);
  return { ...budget, spentTodayUsd: spent / MICRO, remainingTodayUsd: Math.max(0, budget.dailyUsd - spent / MICRO) };
}

export const budgetInput = z.object({
  perRunUsd: z.coerce.number().min(0.05).max(25), dailyUsd: z.coerce.number().min(0).max(500), autoReverify: z.boolean().default(false), reason: z.string().trim().min(3, "Give a reason").max(500),
}).refine((b) => b.perRunUsd <= Math.max(b.dailyUsd, 0.05) || b.dailyUsd === 0, { message: "The per-run limit cannot exceed the daily limit.", path: ["perRunUsd"] });

/** A material budget change is audited with a reason. A daily limit of 0 switches paid enrichment off. */
export async function setBudget(ctx: Ctx, input: z.infer<typeof budgetInput>): Promise<void> {
  authorize(ctx, "integration:manage");
  const { reason, ...budget } = input;
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    const before = { ...DEFAULT_BUDGET, ...org.settings.enrichment };
    await tx.update(organizations).set({ settings: { ...org.settings, enrichment: budget } }).where(eq(organizations.id, ctx.organizationId));
    await audit(tx, ctx, { action: "enrichment.budget_changed", objectType: "organization", objectId: ctx.organizationId, reason, details: { before, after: budget } });
  });
}

/** Cost the next run may spend: the smaller of the per-run limit (or an explicit request) and what is left today. Throws when nothing is left. */
export async function allowance(organizationId: string, requestedUsd?: number): Promise<number> {
  const budget = await readBudget(organizationId);
  const remaining = budget.dailyUsd - (await spentTodayMicro(organizationId)) / MICRO;
  if (remaining <= 0) throw new AppError("BUDGET_EXCEEDED", "The daily enrichment budget has been reached. It resets at 00:00 UTC, or an administrator can raise it under Settings, Enrichment.");
  return Math.min(requestedUsd ?? budget.perRunUsd, budget.perRunUsd, remaining);
}
