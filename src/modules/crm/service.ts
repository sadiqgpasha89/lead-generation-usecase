import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, audienceListMembers, crmConnections, crmObjectMappings, scoreSnapshots, signals, webhookEvents } from "@/db/schema";
import { systemDb } from "@/db/client";
import { withTenant, type Tx } from "@/db/tenant";
import { sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, conflict, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit, type Actor } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { credentialFingerprint, hubspot, hubspotConfigured, hubspotWebhookBody, requireDomain, verifyHubSpotSignature, type HubSpotCompany } from "./hubspot";

/**
 * HubSpot account sync. Direction and ownership are fixed so the two systems cannot fight over a field:
 *  - This app CREATES a company only when none matches by domain, sending name, domain and industry.
 *  - For an existing company it writes ONLY the two properties it owns (kan_fit_score, kan_top_signal).
 *  - From HubSpot it reads lifecycle stage and owner. A "customer" lifecycle stage protects the account locally
 *    (it can only add protection, never remove it). Nothing else flows back.
 *  - No contacts, emails or other personal data are sent.
 * Writes always go through a preview the user has seen, and re-check eligibility at apply time.
 */
const PROVIDER = "hubspot";
export const MAX_SYNC_BATCH = 25;
const BLOCKED_STATUSES = ["competitor", "excluded", "archived"] as const;
const PROTECTED = ["customer", "competitor", "partner", "excluded", "archived"] as const;

/* ───── connection ───── */

export async function getConnection(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select({ status: crmConnections.status, connectedAt: crmConnections.connectedAt, lastCheckedAt: crmConnections.lastCheckedAt, lastError: crmConnections.lastError })
      .from(crmConnections).where(and(eq(crmConnections.organizationId, ctx.organizationId), eq(crmConnections.provider, PROVIDER)));
    const [counts] = await tx.select({ n: sql<number>`count(*)::int` }).from(crmObjectMappings).where(and(eq(crmObjectMappings.organizationId, ctx.organizationId), eq(crmObjectMappings.provider, PROVIDER)));
    return { provider: PROVIDER, configured: hubspotConfigured(), webhooksConfigured: Boolean(env().HUBSPOT_CLIENT_SECRET), connection: row ?? null, mappedAccounts: counts?.n ?? 0 };
  });
}

/** Verifies the configured token against HubSpot and links this workspace to it. One workspace per credential. */
export async function connectHubSpot(ctx: Ctx) {
  authorize(ctx, "integration:manage");
  await hubspot.ping();
  const missing = await hubspot.missingOwnedProperties();
  const fingerprint = credentialFingerprint();
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(crmConnections).values({ organizationId: ctx.organizationId, provider: PROVIDER, credentialFingerprint: fingerprint, connectedBy: ctx.userId, lastCheckedAt: new Date() })
      .onConflictDoNothing().returning({ id: crmConnections.id });
    if (!row) {
      const [mine] = await tx.select({ id: crmConnections.id }).from(crmConnections).where(and(eq(crmConnections.organizationId, ctx.organizationId), eq(crmConnections.provider, PROVIDER)));
      if (!mine) throw conflict("This HubSpot credential is already connected to another workspace.");
      await tx.update(crmConnections).set({ status: "connected", lastCheckedAt: new Date(), lastError: null }).where(eq(crmConnections.id, mine.id));
    }
    await audit(tx, ctx, { action: "crm.connected", objectType: "integration", details: { provider: PROVIDER, missingProperties: missing } });
    return { connected: true, missingProperties: missing };
  });
}

export async function disconnectHubSpot(ctx: Ctx) {
  authorize(ctx, "integration:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    await tx.delete(crmConnections).where(and(eq(crmConnections.organizationId, ctx.organizationId), eq(crmConnections.provider, PROVIDER)));
    await audit(tx, ctx, { action: "crm.disconnected", objectType: "integration", details: { provider: PROVIDER } });
  });
  return { connected: false };
}

async function requireConnection(tx: Tx, org: string): Promise<void> {
  const [row] = await tx.select({ id: crmConnections.id }).from(crmConnections).where(and(eq(crmConnections.organizationId, org), eq(crmConnections.provider, PROVIDER), eq(crmConnections.status, "connected")));
  if (!row) throw invalid("HubSpot is not connected for this workspace.");
}

/* ───── sync plan ───── */

export type PlanItem = {
  accountId: string; name: string; domain: string | null; action: "create" | "update" | "skip" | "blocked"; reason: string;
  externalId: string | null; changes: { property: string; from: string | null; to: string }[]; create?: Record<string, string>;
};

export const syncInput = z.object({ accountIds: z.array(z.uuid()).max(MAX_SYNC_BATCH).optional(), audienceId: z.uuid().optional() })
  .refine((v) => Boolean(v.accountIds?.length) !== Boolean(v.audienceId), { message: "Provide accountIds or audienceId." });

async function loadAccounts(tx: Tx, org: string, input: z.infer<typeof syncInput>) {
  let ids = input.accountIds ?? [];
  if (input.audienceId) {
    ids = (await tx.select({ id: audienceListMembers.accountId }).from(audienceListMembers).where(and(eq(audienceListMembers.organizationId, org), eq(audienceListMembers.audienceId, input.audienceId))).limit(MAX_SYNC_BATCH)).map((r) => r.id);
  }
  if (!ids.length) return [];
  const rows = await tx.select({ id: accounts.id, name: accounts.legalName, domain: accounts.primaryDomain, industry: accounts.industry, status: accounts.status }).from(accounts)
    .where(and(eq(accounts.organizationId, org), isNull(accounts.deletedAt), inArray(accounts.id, ids)));
  const mappings = await tx.select().from(crmObjectMappings).where(and(eq(crmObjectMappings.organizationId, org), eq(crmObjectMappings.provider, PROVIDER), inArray(crmObjectMappings.accountId, ids)));
  const [scores, sigs] = [
    await tx.select({ accountId: scoreSnapshots.accountId, score: sql<number>`max(${scoreSnapshots.totalScore})` }).from(scoreSnapshots)
      .where(and(eq(scoreSnapshots.organizationId, org), eq(scoreSnapshots.isLatest, true), eq(scoreSnapshots.excluded, false), inArray(scoreSnapshots.accountId, ids))).groupBy(scoreSnapshots.accountId),
    await tx.select({ accountId: signals.accountId, type: signals.signalType, title: signals.title, at: signals.detectedAt }).from(signals)
      .where(and(eq(signals.organizationId, org), eq(signals.status, "accepted"), gt(signals.expiresAt, new Date()), inArray(signals.accountId, ids))).orderBy(desc(signals.detectedAt)).limit(500),
  ];
  return rows.map((a) => ({
    ...a, externalId: mappings.find((m) => m.accountId === a.id)?.externalId ?? null,
    fitScore: scores.find((s) => s.accountId === a.id)?.score ?? null,
    topSignal: ((s) => (s ? `${s.type.replaceAll("_", " ")}: ${s.title}`.slice(0, 250) : null))(sigs.find((x) => x.accountId === a.id)),
  }));
}

/** Read-only: compares each account with HubSpot and says exactly what an apply would do. */
export async function previewSync(ctx: Ctx, input: z.infer<typeof syncInput>): Promise<{ items: PlanItem[]; missingProperties: string[] }> {
  authorize(ctx, "crm:sync");
  return planSync(ctx.organizationId, input);
}

async function planSync(org: string, input: z.infer<typeof syncInput>): Promise<{ items: PlanItem[]; missingProperties: string[] }> {
  const accountsToSync = await withTenant(org, async (tx) => { await requireConnection(tx, org); return loadAccounts(tx, org, input); });
  const missing = await hubspot.missingOwnedProperties();
  const items: PlanItem[] = [];
  for (const a of accountsToSync) {
    const base = { accountId: a.id, name: a.name, domain: a.domain, externalId: a.externalId, changes: [] as PlanItem["changes"] };
    if ((BLOCKED_STATUSES as readonly string[]).includes(a.status)) { items.push({ ...base, action: "blocked", reason: `Accounts with status ${a.status} are never sent to the CRM.` }); continue; }
    if (!a.domain) { items.push({ ...base, action: "blocked", reason: "No domain, so it cannot be matched in HubSpot." }); continue; }
    let company: HubSpotCompany | null = null;
    if (a.externalId) company = await hubspot.getCompany(a.externalId).catch((e: unknown) => { if (e instanceof AppError && e.code === "PROVIDER_UNAVAILABLE" && /rejected the request/.test(e.message)) return null; throw e; });
    if (!company) {
      const found = await hubspot.findCompanyByDomain(requireDomain(a.domain));
      if (found.ambiguous) { items.push({ ...base, action: "blocked", reason: "Several HubSpot companies share this domain. Merge them in HubSpot first." }); continue; }
      company = found.company;
    }
    const owned: Record<string, string> = {};
    if (a.fitScore !== null && !missing.includes("kan_fit_score")) owned.kan_fit_score = String(a.fitScore);
    if (a.topSignal && !missing.includes("kan_top_signal")) owned.kan_top_signal = a.topSignal;
    if (!company) {
      const create: Record<string, string> = { name: a.name, domain: a.domain, ...(a.industry ? { industry: a.industry } : {}), ...owned };
      items.push({ ...base, action: "create", reason: "No HubSpot company has this domain.", changes: Object.entries(create).map(([property, to]) => ({ property, from: null, to })), create });
      continue;
    }
    const changes = Object.entries(owned).filter(([k, v]) => (company!.properties[k] ?? null) !== v).map(([property, to]) => ({ property, from: company!.properties[property] ?? null, to }));
    items.push({ ...base, externalId: company.id, action: changes.length ? "update" : "skip", reason: changes.length ? "Only KAN-owned properties are updated; existing HubSpot values are left alone." : "HubSpot is already up to date.", changes });
  }
  return { items, missingProperties: missing };
}

export type ApplyResult = { accountId: string; name: string; action: PlanItem["action"]; status: "done" | "skipped" | "failed"; detail: string };

/** Recomputes the plan at apply time (state may have changed since the preview) and then writes it. */
export async function applySync(ctx: Ctx, input: z.infer<typeof syncInput>, options: { pauseMs?: number } = {}): Promise<{ results: ApplyResult[]; missingProperties: string[] }> {
  authorize(ctx, "crm:sync");
  return applyPlan(ctx.organizationId, ctx, input, options);
}

/**
 * Sync one account on behalf of an approved workflow run. The approval is the authorization, so there is no role check here;
 * the same plan rules apply (blocked statuses, KAN-owned properties only) and the audit entry names the run.
 */
export async function syncAccountForWorkflow(org: string, accountId: string, runId: string): Promise<ApplyResult> {
  const { results } = await applyPlan(org, { organizationId: org, actorType: "system" }, { accountIds: [accountId] }, { pauseMs: 0 }, { workflowRunId: runId });
  return results[0] ?? { accountId, name: "", action: "skip", status: "skipped", detail: "Account not found." };
}

async function applyPlan(org: string, actor: Actor, input: z.infer<typeof syncInput>, options: { pauseMs?: number }, extra: Record<string, unknown> = {}): Promise<{ results: ApplyResult[]; missingProperties: string[] }> {
  const { items, missingProperties } = await planSync(org, input);
  const pause = options.pauseMs ?? 250; // HubSpot search allows about 5 requests per second
  const results: ApplyResult[] = [];
  for (const item of items) {
    const result = (status: ApplyResult["status"], detail: string): ApplyResult => ({ accountId: item.accountId, name: item.name, action: item.action, status, detail });
    if (item.action === "blocked" || item.action === "skip") { results.push(result("skipped", item.reason)); continue; }
    try {
      const props = Object.fromEntries(item.changes.map((c) => [c.property, c.to]));
      const company = item.action === "create" ? await hubspot.createCompany(item.create!) : await hubspot.updateCompany(item.externalId!, props);
      await withTenant(org, async (tx) => {
        await tx.insert(crmObjectMappings).values({ organizationId: org, provider: PROVIDER, accountId: item.accountId, externalId: company.id, lastSyncedAt: new Date(), lastDirection: "outbound", syncedHash: sha256(JSON.stringify(props)) })
          .onConflictDoUpdate({ target: [crmObjectMappings.organizationId, crmObjectMappings.provider, crmObjectMappings.accountId], set: { externalId: company.id, lastSyncedAt: new Date(), lastDirection: "outbound", syncedHash: sha256(JSON.stringify(props)) } });
        await audit(tx, actor, { action: item.action === "create" ? "crm.company_created" : "crm.company_updated", objectType: "account", objectId: item.accountId, details: { provider: PROVIDER, externalId: company.id, properties: Object.keys(props), ...extra } });
      });
      results.push(result("done", item.action === "create" ? "Created in HubSpot." : "Updated in HubSpot."));
    } catch (error) {
      log.error("crm sync item failed", { organizationId: org, errorName: (error as Error).name });
      results.push(result("failed", error instanceof AppError ? error.message.slice(0, 200) : "Unexpected error. See logs."));
    }
    if (pause) await new Promise((r) => setTimeout(r, pause));
  }
  return { results, missingProperties };
}

/* ───── read context and inbound protection ───── */

/** Live, read-only CRM context for one account. Returns connected:false rather than guessing when not linked. */
export async function getCrmContext(ctx: Ctx, accountId: string) {
  authorize(ctx, "data:read");
  const { account, mapping, connected } = await withTenant(ctx.organizationId, async (tx) => {
    const [a] = await tx.select({ id: accounts.id, domain: accounts.primaryDomain }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!a) throw notFound("Account");
    const [m] = await tx.select({ externalId: crmObjectMappings.externalId, lastSyncedAt: crmObjectMappings.lastSyncedAt }).from(crmObjectMappings).where(and(eq(crmObjectMappings.organizationId, ctx.organizationId), eq(crmObjectMappings.accountId, accountId), eq(crmObjectMappings.provider, PROVIDER)));
    const [c] = await tx.select({ id: crmConnections.id }).from(crmConnections).where(and(eq(crmConnections.organizationId, ctx.organizationId), eq(crmConnections.provider, PROVIDER), eq(crmConnections.status, "connected")));
    return { account: a, mapping: m ?? null, connected: Boolean(c) };
  });
  if (!connected) return { connected: false as const, source: "HubSpot", note: "HubSpot is not connected for this workspace." };
  const company = mapping ? await hubspot.getCompany(mapping.externalId) : account.domain ? (await hubspot.findCompanyByDomain(account.domain)).company : null;
  if (!company) return { connected: true as const, found: false as const, source: "HubSpot", fetchedAt: new Date().toISOString(), note: "No matching HubSpot company." };
  const p = company.properties;
  return {
    connected: true as const, found: true as const, source: "HubSpot", fetchedAt: new Date().toISOString(), companyId: company.id, lifecycleStage: p.lifecyclestage ?? null,
    ownerId: p.hubspot_owner_id ?? null, lastModified: p.hs_lastmodifieddate ?? null, lastContacted: p.notes_last_contacted ?? null, linkedBySync: Boolean(mapping),
  };
}

/** Pulls lifecycle stage for a mapped account. A "customer" stage can only add local protection. */
export async function refreshFromCrm(org: string, accountId: string): Promise<{ changed: boolean }> {
  const target = await withTenant(org, async (tx) => {
    const [row] = await tx.select({ externalId: crmObjectMappings.externalId, status: accounts.status }).from(crmObjectMappings)
      .innerJoin(accounts, eq(accounts.id, crmObjectMappings.accountId)).where(and(eq(crmObjectMappings.organizationId, org), eq(crmObjectMappings.accountId, accountId), eq(crmObjectMappings.provider, PROVIDER)));
    return row;
  });
  if (!target) return { changed: false };
  const company = await hubspot.getCompany(target.externalId);
  const stage = company.properties.lifecyclestage ?? null;
  const protect = stage === "customer" && !(PROTECTED as readonly string[]).includes(target.status);
  await withTenant(org, async (tx) => {
    if (protect) {
      await tx.update(accounts).set({ status: "customer" }).where(and(eq(accounts.organizationId, org), eq(accounts.id, accountId)));
      await audit(tx, { organizationId: org, actorType: "system" }, { action: "crm.account_protected", objectType: "account", objectId: accountId, reason: "HubSpot lifecycle stage is customer.", details: { provider: PROVIDER, previousStatus: target.status } });
    }
    await tx.update(crmObjectMappings).set({ lastSyncedAt: new Date(), lastDirection: "inbound" }).where(and(eq(crmObjectMappings.organizationId, org), eq(crmObjectMappings.accountId, accountId), eq(crmObjectMappings.provider, PROVIDER)));
  });
  return { changed: protect };
}

export async function refreshAccount(ctx: Ctx, accountId: string) {
  authorize(ctx, "crm:sync");
  return refreshFromCrm(ctx.organizationId, accountId);
}

/* ───── webhook ───── */

/** Verifies and processes a HubSpot webhook batch. Event ids make redelivery safe; the payload only says WHICH company changed, values are re-read from the API. */
export async function processHubSpotWebhook(input: { method: string; url: string; body: string; timestamp: string | null; signature: string | null }): Promise<{ received: number; processed: number; ignored: number }> {
  verifyHubSpotSignature(input);
  const events = hubspotWebhookBody.parse(JSON.parse(input.body) as unknown);
  const out = { received: events.length, processed: 0, ignored: 0 };
  for (const e of events) {
    if (!e.subscriptionType.startsWith("company.")) { out.ignored++; continue; }
    const [existing] = await systemDb().select({ id: webhookEvents.id, status: webhookEvents.processingStatus }).from(webhookEvents).where(and(eq(webhookEvents.provider, PROVIDER), eq(webhookEvents.providerEventId, e.eventId)));
    if (existing?.status === "processed") { out.ignored++; continue; }
    const [mapping] = await systemDb().select({ org: crmObjectMappings.organizationId, accountId: crmObjectMappings.accountId }).from(crmObjectMappings).where(and(eq(crmObjectMappings.provider, PROVIDER), eq(crmObjectMappings.externalId, e.objectId)));
    if (!mapping) { out.ignored++; continue; } // a company we never synced: nothing to protect
    const eventRow = existing ?? (await systemDb().insert(webhookEvents).values({ organizationId: mapping.org, provider: PROVIDER, providerEventId: e.eventId, eventType: e.subscriptionType, occurredAt: e.occurredAt ? new Date(e.occurredAt) : null, processingStatus: "received" }).onConflictDoNothing().returning({ id: webhookEvents.id }))[0];
    try {
      await refreshFromCrm(mapping.org, mapping.accountId);
      if (eventRow) await systemDb().update(webhookEvents).set({ processingStatus: "processed", processedAt: new Date() }).where(eq(webhookEvents.id, eventRow.id));
      out.processed++;
    } catch (error) {
      if (eventRow) await systemDb().update(webhookEvents).set({ processingStatus: "failed" }).where(eq(webhookEvents.id, eventRow.id));
      throw error; // non-2xx makes HubSpot redeliver; the failed row is reprocessed
    }
  }
  return out;
}
