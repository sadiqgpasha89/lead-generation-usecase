import { and, asc, desc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { alertDeliveries, alertEmailDeliveries, alertEmailPreferences, alertWebhooks, organizations, auditLogs, authEvents, memberships, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { decryptSecret, encryptSecret, hmac, randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, conflict, invalid, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { audit } from "@/modules/audit/service";
import { readSettings } from "@/modules/governance/kill-switch";
import { emailProvider, providerAllowed } from "@/modules/integrations/email";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * Security alerts by signed webhook. An administrator registers an https endpoint and picks the rules that should notify it.
 *  - Rules match audit entries written after the webhook was created (never history), or, for repeated failed sign-ins, the sign-in events of members.
 *  - Payloads carry the event name, time, organization id and internal ids only: no names, addresses, free text or reasons.
 *  - Every delivery has a stable id and is unique per webhook and event, so replays are safe; failures retry with growing delays and then stop.
 *  - Each request is signed: header `x-kan-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. Receivers should reject old timestamps.
 * Matching runs after administrative changes made through the API, from the daily maintenance run, and on demand. It is not instantaneous for every path.
 */
export const RULES = {
  legal_hold: { label: "Legal hold placed or released", actions: ["retention.legal_hold_placed", "retention.legal_hold_released"] },
  two_factor: { label: "Two-factor reset or policy changed", actions: ["mfa.reset", "mfa.required", "mfa.optional"] },
  identity: { label: "SSO or SCIM configuration changed", prefixes: ["sso.", "scim."] },
  sign_in_policy: { label: "Sign-in or organization policy changed", actions: ["security.policy_changed", "settings.updated"] },
  membership: { label: "Roles, invitations or access changed", prefixes: ["user."] },
  privacy: { label: "Privacy request opened or erasure completed", actions: ["privacy.request_opened", "privacy.request_erasure_fulfilled"] },
  failed_sign_ins: { label: `Repeated failed sign-ins for a member (${5} in an hour)` },
} as const;
export type RuleId = keyof typeof RULES;
export const FAILED_THRESHOLD = 5;
export const MAX_ATTEMPTS = 5;
const BACKOFF_MIN = [1, 5, 30, 120, 720];
const PURPOSE = "alert-webhook";
const MAX_WEBHOOKS = 5;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (url, init) => fetch(url, init);
/** Test seam. */
export const setWebhookFetch = (f: FetchLike | undefined): void => void (fetchImpl = f ?? ((url, init) => fetch(url, init)));

export function assertSafeWebhookUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw invalid("The webhook address is not a valid URL."); }
  const host = url.hostname.toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (url.username || url.password) throw invalid("The webhook address must not contain credentials.");
  if (local && env().APP_ENV !== "production") return url;
  if (url.protocol !== "https:") throw invalid("The webhook must be reached over https.");
  if (local || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) throw invalid("The webhook must use a public host name.");
  return url;
}

export const sign = (secret: string, timestamp: number, body: string): string => `t=${timestamp},v1=${hmac(secret, `${timestamp}.${body}`)}`;

/* ───── management ───── */

const ruleIds = Object.keys(RULES) as [RuleId, ...RuleId[]];
export const webhookInput = z.object({ name: z.string().trim().min(2).max(60), url: z.string().trim().url().max(500), rules: z.array(z.enum(ruleIds)).min(1) });

export async function createWebhook(ctx: Ctx, input: z.infer<typeof webhookInput>): Promise<{ id: string; secret: string }> {
  authorize(ctx, "integration:manage");
  assertSafeWebhookUrl(input.url);
  const secret = `whsec_${randomToken(32)}`;
  return withTenant(ctx.organizationId, async (tx) => {
    const existing = await tx.select({ id: alertWebhooks.id }).from(alertWebhooks).where(eq(alertWebhooks.organizationId, ctx.organizationId));
    if (existing.length >= MAX_WEBHOOKS) throw conflict(`At most ${MAX_WEBHOOKS} webhooks.`);
    const [row] = await tx.insert(alertWebhooks).values({ organizationId: ctx.organizationId, name: input.name, url: input.url, secretSealed: encryptSecret(secret, env().AUTH_SECRET, PURPOSE), rules: [...new Set(input.rules)], createdBy: ctx.userId }).returning({ id: alertWebhooks.id });
    await audit(tx, ctx, { action: "alerts.webhook_created", objectType: "alert_webhook", objectId: row!.id, details: { rules: input.rules, host: new URL(input.url).hostname } });
    return { id: row!.id, secret }; // shown once
  });
}

export const updateInput = z.object({ enabled: z.boolean().optional(), rules: z.array(z.enum(ruleIds)).min(1).optional() });
export async function updateWebhook(ctx: Ctx, id: string, input: z.infer<typeof updateInput>): Promise<void> {
  authorize(ctx, "integration:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const [w] = await tx.select().from(alertWebhooks).where(and(eq(alertWebhooks.organizationId, ctx.organizationId), eq(alertWebhooks.id, id))).for("update");
    if (!w) throw notFound("Webhook");
    // Re-enabling does not replay what happened while it was off.
    await tx.update(alertWebhooks).set({ ...(input.enabled !== undefined ? { enabled: input.enabled } : {}), ...(input.rules ? { rules: [...new Set(input.rules)] } : {}), ...(input.enabled === true && !w.enabled ? { cursorAt: new Date() } : {}) }).where(eq(alertWebhooks.id, id));
    await audit(tx, ctx, { action: "alerts.webhook_updated", objectType: "alert_webhook", objectId: id, details: { enabled: input.enabled, rules: input.rules } });
  });
}

export async function deleteWebhook(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "integration:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.delete(alertWebhooks).where(and(eq(alertWebhooks.organizationId, ctx.organizationId), eq(alertWebhooks.id, id))).returning({ id: alertWebhooks.id });
    if (!rows.length) throw notFound("Webhook");
    await audit(tx, ctx, { action: "alerts.webhook_deleted", objectType: "alert_webhook", objectId: id });
  });
}

export async function listWebhooks(ctx: Ctx) {
  authorize(ctx, "integration:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const hooks = await tx.select({ id: alertWebhooks.id, name: alertWebhooks.name, url: alertWebhooks.url, rules: alertWebhooks.rules, enabled: alertWebhooks.enabled, createdAt: alertWebhooks.createdAt }).from(alertWebhooks)
      .where(eq(alertWebhooks.organizationId, ctx.organizationId)).orderBy(asc(alertWebhooks.createdAt));
    const deliveries = await tx.select({ id: alertDeliveries.id, webhookId: alertDeliveries.webhookId, rule: alertDeliveries.rule, status: alertDeliveries.status, attempts: alertDeliveries.attempts, lastError: alertDeliveries.lastError, createdAt: alertDeliveries.createdAt, sentAt: alertDeliveries.sentAt })
      .from(alertDeliveries).where(eq(alertDeliveries.organizationId, ctx.organizationId)).orderBy(desc(alertDeliveries.createdAt)).limit(30);
    // The address can contain a token in its path; show only the host.
    return { webhooks: hooks.map((h) => ({ ...h, url: undefined, host: new URL(h.url).hostname })), deliveries };
  });
}

/* ───── matching and delivery ───── */

type Candidate = { eventKey: string; rule: RuleId; payload: Record<string, unknown>; at: Date };

function ruleFor(action: string): RuleId | null {
  for (const [id, r] of Object.entries(RULES) as [RuleId, (typeof RULES)[RuleId]][]) {
    if ("actions" in r && (r.actions as readonly string[]).includes(action)) return id;
    if ("prefixes" in r && r.prefixes.some((p) => action.startsWith(p))) return id;
  }
  return null;
}

async function failedSignInEvents(org: string, since: Date): Promise<Candidate[]> {
  const hourAgo = new Date(Date.now() - 3_600_000);
  const rows = await systemDb().select({ userId: users.id, n: sql<number>`count(*)::int` }).from(authEvents)
    .innerJoin(users, eq(users.authSubject, authEvents.authSubject)).innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.organizationId, org)))
    .where(and(eq(authEvents.kind, "sign_in_failed"), gte(authEvents.at, hourAgo > since ? hourAgo : since))).groupBy(users.id).having(sql`count(*) >= ${FAILED_THRESHOLD}`);
  const bucket = Math.floor(Date.now() / 3_600_000);
  return rows.map((r) => ({ eventKey: `failed:${r.userId}:${bucket}`, rule: "failed_sign_ins" as const, at: new Date(), payload: { event: "failed_sign_ins", userId: r.userId, failures: r.n, windowMinutes: 60 } }));
}

type Sub = { rules: string[]; cursor: Date };

/** Finds new matching events and queues one delivery per subscriber (webhook, or owner/admin for email) and event. Idempotent. */
export async function queueAlerts(org: string): Promise<number> {
  const { hooks, settings } = await withTenant(org, async (tx) => ({
    hooks: await tx.select().from(alertWebhooks).where(and(eq(alertWebhooks.organizationId, org), eq(alertWebhooks.enabled, true))),
    settings: (await readSettings(tx, org)).settings,
  }));
  const email = settings.alertEmail && settings.alertEmail.rules.length ? { rules: settings.alertEmail.rules, cursor: new Date(settings.alertEmail.since) } : null;
  const subs: Sub[] = [...hooks.map((h) => ({ rules: h.rules, cursor: h.cursorAt })), ...(email ? [email] : [])];
  if (!subs.length) return 0;
  const oldest = new Date(Math.min(...subs.map((h) => h.cursor.getTime())));
  const failed = subs.some((x) => x.rules.includes("failed_sign_ins")) ? await failedSignInEvents(org, oldest) : []; // outside the tenant transaction: it reads the global sign-in table
  const recipients = email ? await alertRecipients(org) : [];
  let queued = 0;
  await withTenant(org, async (tx) => {
    const entries = await tx.select().from(auditLogs).where(and(eq(auditLogs.organizationId, org), gte(auditLogs.createdAt, oldest))).orderBy(asc(auditLogs.createdAt)).limit(500);
    const candidates: Candidate[] = [
      ...entries.flatMap((e) => { const rule = ruleFor(e.action); return rule ? [{ eventKey: `audit:${e.id}`, rule, at: e.createdAt, payload: { event: e.action, auditId: e.id, actorUserId: e.actorUserId, objectType: e.objectType, objectId: e.objectId, outcome: e.outcome } }] : []; }),
      ...failed,
    ];
    const full = (c: Candidate) => ({ ...c.payload, at: c.at.toISOString(), organizationId: org, rule: c.rule });
    for (const h of hooks) for (const c of candidates) {
      if (!h.rules.includes(c.rule) || c.at <= h.cursorAt) continue;
      const r = await tx.insert(alertDeliveries).values({ organizationId: org, webhookId: h.id, eventKey: c.eventKey, rule: c.rule, payload: full(c) }).onConflictDoNothing().returning({ id: alertDeliveries.id });
      if (r.length) queued++;
    }
    const muted = email ? await mutedByUser(tx, org) : new Map<string, string[]>();
    if (email) for (const c of candidates) {
      if (!email.rules.includes(c.rule) || c.at <= email.cursor) continue;
      for (const userId of recipients) {
        if (muted.get(userId)?.includes(c.rule)) continue;
        const r = await tx.insert(alertEmailDeliveries).values({ organizationId: org, userId, eventKey: c.eventKey, rule: c.rule, payload: full(c) }).onConflictDoNothing().returning({ id: alertEmailDeliveries.id });
        if (r.length) queued++;
      }
    }
  });
  return queued;
}

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];
async function mutedByUser(tx: Tx, org: string): Promise<Map<string, string[]>> {
  const rows = await tx.select({ userId: alertEmailPreferences.userId, muted: alertEmailPreferences.mutedRules }).from(alertEmailPreferences).where(eq(alertEmailPreferences.organizationId, org));
  return new Map(rows.map((r) => [r.userId, r.muted]));
}

export const preferenceInput = z.object({ mutedRules: z.array(z.enum(ruleIds)) });

/** A member's own mute list. It only narrows what the organization already sends to them; it never adds mail. */
export async function setMyEmailPreferences(ctx: Ctx, input: z.infer<typeof preferenceInput>): Promise<void> {
  const mutedRules = [...new Set(input.mutedRules)];
  await withTenant(ctx.organizationId, async (tx) => {
    await tx.insert(alertEmailPreferences).values({ organizationId: ctx.organizationId, userId: ctx.userId, mutedRules })
      .onConflictDoUpdate({ target: [alertEmailPreferences.organizationId, alertEmailPreferences.userId], set: { mutedRules, updatedAt: new Date() } });
    await audit(tx, ctx, { action: "alerts.email_preference_updated", objectType: "user", objectId: ctx.userId, details: { mutedRules } });
  });
}

export async function getMyEmailPreferences(ctx: Ctx): Promise<{ mutedRules: string[]; receives: boolean }> {
  return withTenant(ctx.organizationId, async (tx) => {
    const muted = (await mutedByUser(tx, ctx.organizationId)).get(ctx.userId) ?? [];
    const configured = (await readSettings(tx, ctx.organizationId)).settings.alertEmail;
    return { mutedRules: muted, receives: !!configured?.rules.length && ["owner", "admin"].includes(ctx.role) };
  });
}

/** Active owners and administrators: the people security notices go to. */
async function alertRecipients(org: string): Promise<string[]> {
  const rows = await systemDb().select({ id: users.id }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, org), eq(memberships.status, "active"), inArray(memberships.role, ["owner", "admin"]), eq(users.status, "active")));
  return rows.map((r) => r.id);
}

async function post(hook: { url: string; secretSealed: string }, deliveryId: string, payload: Record<string, unknown>): Promise<void> {
  const url = assertSafeWebhookUrl(hook.url);
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  let res: Response;
  try {
    res = await fetchImpl(url.toString(), { method: "POST", redirect: "manual", signal: AbortSignal.timeout(8_000), headers: { "content-type": "application/json", "x-kan-delivery": deliveryId, "x-kan-signature": sign(decryptSecret(hook.secretSealed, env().AUTH_SECRET, PURPOSE), ts, body) }, body });
  } catch { throw new AppError("PROVIDER_UNAVAILABLE", "The webhook could not be reached."); }
  if (!res.ok) throw new AppError("PROVIDER_UNAVAILABLE", `The webhook answered HTTP ${res.status}.`);
}

/** Sends due deliveries. Failures are recorded and retried later; nothing here throws to the caller. */
export async function sendDue(org: string, limit = 20): Promise<{ sent: number; failed: number }> {
  const due = await withTenant(org, (tx) => tx.select({ d: alertDeliveries, hook: alertWebhooks }).from(alertDeliveries).innerJoin(alertWebhooks, eq(alertWebhooks.id, alertDeliveries.webhookId))
    .where(and(eq(alertDeliveries.organizationId, org), or(eq(alertDeliveries.status, "pending"), eq(alertDeliveries.status, "failed")), lte(alertDeliveries.nextAttemptAt, new Date()), eq(alertWebhooks.enabled, true)))
    .orderBy(asc(alertDeliveries.createdAt)).limit(limit));
  let sent = 0, failed = 0;
  for (const { d, hook } of due) {
    try {
      await post(hook, d.id, d.payload);
      await withTenant(org, (tx) => tx.update(alertDeliveries).set({ status: "sent", attempts: d.attempts + 1, sentAt: new Date(), lastError: null }).where(eq(alertDeliveries.id, d.id)));
      sent++;
    } catch (error) {
      const attempts = d.attempts + 1;
      const dead = attempts >= MAX_ATTEMPTS;
      const delay = (BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)]! * 60_000) * (0.8 + Math.random() * 0.4);
      await withTenant(org, (tx) => tx.update(alertDeliveries).set({ status: dead ? "dead" : "failed", attempts, nextAttemptAt: new Date(Date.now() + delay), lastError: error instanceof AppError ? error.message.slice(0, 200) : "Unexpected error." }).where(eq(alertDeliveries.id, d.id)));
      failed++;
    }
  }
  return { sent, failed };
}

/* ───── email ───── */

export const emailInput = z.object({ rules: z.array(z.enum(ruleIds)), reason: z.string().trim().min(3, "Give a reason").max(500) });

/** Which rules send an email to the organization's owners and administrators. An empty list turns it off. Turning rules on never replays earlier events. */
export async function setEmailAlerts(ctx: Ctx, input: z.infer<typeof emailInput>): Promise<void> {
  authorize(ctx, "integration:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    const rules = [...new Set(input.rules)];
    const before = org.settings.alertEmail?.rules ?? [];
    const widened = rules.some((r) => !before.includes(r));
    const next = rules.length ? { rules, since: widened || !org.settings.alertEmail ? new Date().toISOString() : org.settings.alertEmail.since } : undefined;
    const { alertEmail: _old, ...rest } = org.settings;
    await tx.update(organizations).set({ settings: next ? { ...rest, alertEmail: next } : rest }).where(eq(organizations.id, ctx.organizationId));
    await audit(tx, ctx, { action: "alerts.email_updated", objectType: "organization", objectId: ctx.organizationId, reason: input.reason, details: { before, after: rules } });
  });
}

export async function getEmailAlerts(ctx: Ctx) {
  authorize(ctx, "integration:manage");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = (await readSettings(tx, ctx.organizationId)).settings;
    const recent = await tx.select({ id: alertEmailDeliveries.id, rule: alertEmailDeliveries.rule, status: alertEmailDeliveries.status, attempts: alertEmailDeliveries.attempts, lastError: alertEmailDeliveries.lastError, createdAt: alertEmailDeliveries.createdAt })
      .from(alertEmailDeliveries).where(eq(alertEmailDeliveries.organizationId, ctx.organizationId)).orderBy(desc(alertEmailDeliveries.createdAt)).limit(20);
    return { rules: org.alertEmail?.rules ?? [], sender: env().SYSTEM_EMAIL_FROM ?? null, simulated: emailProvider().simulated, recent };
  });
}

export const EMAIL_FROM_FALLBACK = "security-alerts@localhost.invalid";

export function renderEmail(rule: RuleId, payload: Record<string, unknown>, orgName: string): { subject: string; text: string } {
  const label = RULES[rule].label;
  return {
    subject: `[KAN Growth Engine] Security alert: ${label}`,
    text: [
      `A security-relevant event happened in ${orgName}.`, "", `What: ${label}`, `Event: ${String(payload.event)}`, `When (UTC): ${String(payload.at)}`, "",
      "Review who did it and the details in the app:", `${env().APP_URL}/app/settings/security-events`, "",
      "You receive this because you are an owner or administrator and security alert emails are turned on. This message contains no personal data beyond what you can see in the app.",
    ].join("\n"),
  };
}

async function sendDueEmails(org: string, limit = 20): Promise<{ sent: number; failed: number }> {
  const due = await withTenant(org, async (tx) => ({
    rows: await tx.select({ d: alertEmailDeliveries }).from(alertEmailDeliveries).where(and(eq(alertEmailDeliveries.organizationId, org), or(eq(alertEmailDeliveries.status, "pending"), eq(alertEmailDeliveries.status, "failed")), lte(alertEmailDeliveries.nextAttemptAt, new Date()))).orderBy(asc(alertEmailDeliveries.createdAt)).limit(limit),
    muted: await mutedByUser(tx, org),
    name: (await tx.select({ n: organizations.name }).from(organizations).where(eq(organizations.id, org)))[0]?.n ?? "your organization",
  }));
  if (!due.rows.length) return { sent: 0, failed: 0 };
  const provider = emailProvider();
  const recipients = await systemDb().select({ id: users.id, email: users.email, status: users.status }).from(users).where(inArray(users.id, due.rows.map((r) => r.d.userId)));
  const active = new Set(await alertRecipients(org));
  let sent = 0, failed = 0;
  for (const { d } of due.rows) {
    const to = recipients.find((r) => r.id === d.userId);
    try {
      if (!active.has(d.userId) || !to) { await withTenant(org, (tx) => tx.update(alertEmailDeliveries).set({ status: "dead", lastError: "Recipient is no longer an active owner or administrator." }).where(eq(alertEmailDeliveries.id, d.id))); continue; }
      if (due.muted.get(d.userId)?.includes(d.rule)) { await withTenant(org, (tx) => tx.update(alertEmailDeliveries).set({ status: "dead", lastError: "Muted by the recipient." }).where(eq(alertEmailDeliveries.id, d.id))); continue; }
      if (!providerAllowed(provider)) throw new AppError("FORBIDDEN", "Real email is not enabled in this environment.");
      const from = env().SYSTEM_EMAIL_FROM ?? (provider.simulated ? EMAIL_FROM_FALLBACK : null);
      if (!from) throw new AppError("PROVIDER_UNAVAILABLE", "SYSTEM_EMAIL_FROM is not set.");
      const m = renderEmail(d.rule as RuleId, d.payload, due.name);
      await provider.send({ idempotencyKey: `alert-email:${d.id}`, from, to: to.email, subject: m.subject, text: m.text, headers: { "x-kan-alert": d.rule } });
      await withTenant(org, (tx) => tx.update(alertEmailDeliveries).set({ status: "sent", attempts: d.attempts + 1, sentAt: new Date(), lastError: null }).where(eq(alertEmailDeliveries.id, d.id)));
      sent++;
    } catch (error) {
      const attempts = d.attempts + 1;
      const delay = (BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)]! * 60_000) * (0.8 + Math.random() * 0.4);
      await withTenant(org, (tx) => tx.update(alertEmailDeliveries).set({ status: attempts >= MAX_ATTEMPTS ? "dead" : "failed", attempts, nextAttemptAt: new Date(Date.now() + delay), lastError: error instanceof AppError ? error.message.slice(0, 200) : "Unexpected error." }).where(eq(alertEmailDeliveries.id, d.id)));
      failed++;
    }
  }
  return { sent, failed };
}

/** Queue and send. Safe to call from anywhere; never throws. Cheap when no webhook is enabled. */
export async function dispatchAlerts(org: string): Promise<{ queued: number; sent: number; failed: number }> {
  try {
    const queued = await queueAlerts(org);
    const hooks = await sendDue(org);
    const mail = await sendDueEmails(org);
    return { queued, sent: hooks.sent + mail.sent, failed: hooks.failed + mail.failed };
  } catch (error) {
    log.error("alert dispatch failed", { organizationId: org, errorName: (error as Error).name });
    return { queued: 0, sent: 0, failed: 0 };
  }
}

/** Sends a harmless test event to one webhook so the receiver can be checked. Not stored as a delivery. */
export async function testWebhook(ctx: Ctx, id: string): Promise<{ ok: true }> {
  authorize(ctx, "integration:manage");
  const hook = await withTenant(ctx.organizationId, async (tx) => (await tx.select().from(alertWebhooks).where(and(eq(alertWebhooks.organizationId, ctx.organizationId), eq(alertWebhooks.id, id))))[0]);
  if (!hook) throw notFound("Webhook");
  await post(hook, `test-${randomToken(6)}`, { event: "test", organizationId: ctx.organizationId, at: new Date().toISOString(), rule: "test" });
  return { ok: true };
}

export const dispatchNow = async (ctx: Ctx) => { authorize(ctx, "integration:manage"); return dispatchAlerts(ctx.organizationId); };
