import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { accountContacts, contacts, enrichmentAttempts } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AppError } from "@/lib/errors";
import { log } from "@/lib/logger";
import { withRetry } from "@/lib/resilience";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { getVerificationProvider } from "@/modules/integrations/providers";
import { STALE_VERIFICATION_DAYS } from "@/modules/quality/service";
import { allowance, MICRO, readBudget } from "./budget";

/**
 * Scheduled re-verification of contact emails that are stale. Only checks addresses already held; it never fetches new people.
 * Bounded by a per-run record limit and the organization's daily budget. A result of "invalid" downgrades the contact so it stops
 * counting as usable; an inconclusive result changes nothing. Replay-safe: one attempt row per account per UTC day.
 */
export const REVERIFY_LIMIT = 50;
const staleBefore = (now: Date): Date => new Date(now.getTime() - STALE_VERIFICATION_DAYS * 86_400_000);

export type ReverifySummary = { status: "completed" | "disabled" | "no_provider" | "budget_exhausted"; considered: number; checked: number; stillValid: number; invalid: number; inconclusive: number; spentUsd: number };
const none = (status: ReverifySummary["status"]): ReverifySummary => ({ status, considered: 0, checked: 0, stillValid: 0, invalid: 0, inconclusive: 0, spentUsd: 0 });

const staleWhere = (org: string, now: Date) => and(
  eq(accountContacts.organizationId, org), isNull(contacts.deletedAt), sql`${contacts.businessEmail} is not null`, inArray(contacts.verificationStatus, ["verified", "provider_reported"]),
  or(isNull(contacts.lastVerifiedAt), lt(contacts.lastVerifiedAt, staleBefore(now))),
);

export async function countStale(org: string, now = new Date()): Promise<number> {
  return withTenant(org, async (tx) => {
    const [r] = await tx.select({ n: sql<number>`count(distinct ${contacts.id})::int` }).from(accountContacts).innerJoin(contacts, eq(contacts.id, accountContacts.contactId)).where(staleWhere(org, now));
    return r?.n ?? 0;
  });
}

/** `actor` is a user for a manual run and null for the scheduled run. Scheduled runs only proceed when the organization opted in. */
export async function reverifyStale(org: string, actor: Ctx | null, now = new Date()): Promise<ReverifySummary> {
  if (actor) authorize(actor, "integration:manage");
  const budget = await readBudget(org);
  if (!actor && !budget.autoReverify) return none("disabled");
  let verifier;
  try { verifier = getVerificationProvider(); } catch { return none("no_provider"); }
  const perRecord = verifier.meta.costPerRecordUsd;

  let allowedUsd: number;
  try { allowedUsd = await allowance(org); } catch (e) { if (e instanceof AppError && e.code === "BUDGET_EXCEEDED") return none("budget_exhausted"); throw e; }
  // Spend limits are applied before calling the provider, so the batch size is what the budget can pay for.
  const affordable = perRecord > 0 ? Math.floor(allowedUsd / perRecord + 1e-6) : REVERIFY_LIMIT;
  const limit = Math.min(REVERIFY_LIMIT, affordable);
  if (limit < 1) return none("budget_exhausted");

  const runKey = `reverify:${now.toISOString().slice(0, 10)}`;
  const rows = await withTenant(org, (tx) => tx.select({ contactId: contacts.id, accountId: accountContacts.accountId, email: contacts.businessEmail, status: contacts.verificationStatus, confidence: contacts.confidence })
    .from(accountContacts).innerJoin(contacts, eq(contacts.id, accountContacts.contactId)).where(staleWhere(org, now))
    .orderBy(sql`${contacts.lastVerifiedAt} asc nulls first`, asc(contacts.id)).limit(limit));
  const summary = { ...none("completed"), considered: rows.length };
  const seen = new Set<string>();
  const perAccount = new Map<string, { checked: number; invalid: number }>();
  for (const r of rows) {
    if (seen.has(r.contactId)) continue; // a contact linked to several accounts is checked once
    seen.add(r.contactId);
    try {
      const result = await withRetry(() => verifier.verify(r.email!));
      summary.checked++;
      const tally = perAccount.get(r.accountId) ?? { checked: 0, invalid: 0 };
      tally.checked++;
      if (result.status === "invalid") {
        summary.invalid++; tally.invalid++;
        await withTenant(org, (tx) => tx.update(contacts).set({ verificationStatus: "invalid", lastVerifiedAt: new Date(result.checkedAt) }).where(eq(contacts.id, r.contactId)));
      } else if (result.status === "verified") {
        summary.stillValid++;
        await withTenant(org, (tx) => tx.update(contacts).set({ verificationStatus: "verified", lastVerifiedAt: new Date(result.checkedAt), confidence: Math.max(r.confidence, result.confidence) }).where(eq(contacts.id, r.contactId)));
      } else summary.inconclusive++; // left as it was, so it is retried on a later run
      perAccount.set(r.accountId, tally);
    } catch (error) {
      log.warn("reverification stopped", { organizationId: org, errorCode: error instanceof AppError ? error.code : "PROVIDER_UNAVAILABLE" });
      break; // a failing provider stops the run; the breaker and the next scheduled run take over
    }
  }
  summary.spentUsd = summary.checked * perRecord;
  for (const [accountId, t] of perAccount) {
    const existing = await withTenant(org, (tx) => tx.select({ cost: enrichmentAttempts.costMicroUsd, n: enrichmentAttempts.recordsReturned, bad: enrichmentAttempts.recordsAccepted }).from(enrichmentAttempts)
      .where(and(eq(enrichmentAttempts.organizationId, org), eq(enrichmentAttempts.accountId, accountId), eq(enrichmentAttempts.runKey, runKey), eq(enrichmentAttempts.providerId, verifier.meta.id), eq(enrichmentAttempts.stage, "reverification"))));
    const prev = existing[0];
    // Re-running on the same day adds to that day's row so spend stays accurate.
    await withTenant(org, (tx) => tx.insert(enrichmentAttempts).values({
      organizationId: org, accountId, runKey, providerId: verifier.meta.id, stage: "reverification", status: "success", recordsReturned: t.checked + (prev?.n ?? 0), recordsAccepted: t.invalid + (prev?.bad ?? 0),
      costMicroUsd: Math.round(t.checked * perRecord * MICRO) + (prev?.cost ?? 0), requestedBy: actor?.userId ?? null,
    }).onConflictDoUpdate({
      target: [enrichmentAttempts.organizationId, enrichmentAttempts.accountId, enrichmentAttempts.runKey, enrichmentAttempts.providerId, enrichmentAttempts.stage],
      set: { recordsReturned: t.checked + (prev?.n ?? 0), recordsAccepted: t.invalid + (prev?.bad ?? 0), costMicroUsd: Math.round(t.checked * perRecord * MICRO) + (prev?.cost ?? 0), startedAt: new Date() },
    }));
  }
  if (summary.checked > 0 || actor) {
    await withTenant(org, (tx) => audit(tx, actor ?? { organizationId: org, actorType: "system" }, { action: "enrichment.reverified", objectType: "organization", objectId: org, details: { trigger: actor ? "manual" : "scheduled", checked: summary.checked, invalid: summary.invalid, stillValid: summary.stillValid, inconclusive: summary.inconclusive, spentUsd: summary.spentUsd } }));
  }
  return summary;
}
