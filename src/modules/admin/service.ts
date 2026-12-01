import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { auditLogs, chatMessages, chatSessions, integrationConnections, invitations, memberships, organizations, replies, ROLES, savedViews, users, type OrgSettings } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken, sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, conflict, invalid, notFound } from "@/lib/errors";
import { provisionUser, revokeSessions } from "@/modules/auth/accounts";
import { audit } from "@/modules/audit/service";
import { invalidateCampaign } from "@/modules/campaigns/invalidate";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx, type Role } from "@/modules/governance/permissions";
import { emailProvider, providerAllowed } from "@/modules/integrations/email";
import { llm } from "@/modules/integrations/llm";
import { enabledPublicSources } from "@/modules/integrations/public-data";
import { syncRepliesToInbox } from "@/modules/inbox/service";
import { expireSignals } from "@/modules/signals/service";

/* ── members and invitations ── */
export async function listMembers(ctx: Ctx) {
  authorize(ctx, "user:manage");
  return withTenant(ctx.organizationId, async (tx) => ({
    members: await tx.select({ userId: users.id, name: users.displayName, email: users.email, role: memberships.role, status: memberships.status }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.organizationId, ctx.organizationId)).orderBy(asc(users.displayName)),
    invitations: await tx.select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt }).from(invitations)
      .where(and(eq(invitations.organizationId, ctx.organizationId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt))).orderBy(desc(invitations.createdAt)),
  }));
}

export const inviteInput = z.object({ email: z.email().max(200).toLowerCase(), role: z.enum(ROLES) });

/** Returns the one-time link. Only its hash is stored; the app does not email invitations. */
export async function invite(ctx: Ctx, input: z.infer<typeof inviteInput>): Promise<{ inviteUrl: string }> {
  authorize(ctx, "user:manage");
  if (input.role === "owner" && ctx.role !== "owner") throw new AppError("FORBIDDEN", "Only an owner can grant ownership.");
  const token = randomToken();
  await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(invitations).values({ organizationId: ctx.organizationId, ...input, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 7 * 86_400_000), createdBy: ctx.userId }).returning({ id: invitations.id });
    await audit(tx, ctx, { action: "user.invited", objectType: "invitation", objectId: row!.id, details: { role: input.role } });
  });
  return { inviteUrl: `${env().APP_URL}/invite/${token}` };
}

export async function readInvitation(token: string) {
  const [row] = await systemDb().select({ invitation: invitations, organizationName: organizations.name }).from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.organizationId)).where(eq(invitations.tokenHash, sha256(token)));
  if (!row || row.invitation.acceptedAt || row.invitation.revokedAt || row.invitation.expiresAt <= new Date()) return null;
  return row;
}

export const acceptInput = z.object({ token: z.string().min(10).max(100), name: z.string().trim().min(2).max(100), password: z.string().min(12, "Use at least 12 characters").max(128) });

export async function acceptInvitation(input: z.infer<typeof acceptInput>): Promise<{ email: string }> {
  const row = await readInvitation(input.token);
  if (!row) throw notFound("Invitation");
  const { invitation } = row;
  const [claimed] = await systemDb().update(invitations).set({ acceptedAt: new Date() }).where(and(eq(invitations.id, invitation.id), isNull(invitations.acceptedAt))).returning({ id: invitations.id });
  if (!claimed) throw conflict("This invitation was already used.");
  const { userId, created } = await provisionUser({ email: invitation.email, name: input.name, password: input.password });
  await systemDb().insert(memberships).values({ organizationId: invitation.organizationId, userId, role: invitation.role })
    .onConflictDoUpdate({ target: [memberships.organizationId, memberships.userId], set: { role: invitation.role, status: "active" } });
  await withTenant(invitation.organizationId, (tx) => audit(tx, { organizationId: invitation.organizationId, userId }, { action: "user.invitation_accepted", objectType: "user", objectId: userId, details: { existingAccount: !created } }));
  return { email: invitation.email };
}

export const memberInput = z.object({ role: z.enum(ROLES).optional(), status: z.enum(["active", "inactive"]).optional() });

export async function updateMember(ctx: Ctx, userId: string, input: z.infer<typeof memberInput>): Promise<void> {
  authorize(ctx, "user:manage");
  await withTenant(ctx.organizationId, async (tx) => {
    await readSettings(tx, ctx.organizationId, true); // serialise ownership checks
    const all = await tx.select().from(memberships).where(eq(memberships.organizationId, ctx.organizationId));
    const target = all.find((m) => m.userId === userId);
    if (!target) throw notFound("Member");
    if ((target.role === "owner" || input.role === "owner") && ctx.role !== "owner") throw new AppError("FORBIDDEN", "Only an owner can change ownership.");
    const losesOwner = target.role === "owner" && ((input.role && input.role !== "owner") || input.status === "inactive");
    if (losesOwner && all.filter((m) => m.role === "owner" && m.status === "active").length <= 1) throw conflict("The organization must keep one active owner.");
    await tx.update(memberships).set({ role: input.role ?? target.role, status: input.status ?? target.status }).where(eq(memberships.id, target.id));
    await audit(tx, ctx, { action: "user.membership_changed", objectType: "user", objectId: userId, details: { role: input.role, status: input.status } });
  });
  await revokeSessions(userId);
}

/* ── settings ── */
export const settingsInput = z.object({
  dailySendCap: z.coerce.number().int().min(1).max(2000),
  contactFrequencyCapPerWeek: z.coerce.number().int().min(1).max(14),
  allowedMarkets: z.array(z.string().trim().toUpperCase().length(2)).max(40),
  senderName: z.string().trim().min(2).max(100),
  senderEmail: z.email().max(200),
  senderVerified: z.boolean(),
  postalFooter: z.string().trim().min(10).max(500),
  allowSelfApproval: z.boolean(),
  replyRetentionDays: z.coerce.number().int().min(30).max(1095),
  reason: z.string().trim().min(3, "Give a reason").max(500),
});

/** Policy and sender changes are material: they void existing campaign approvals. */
export async function updateSettings(ctx: Ctx, input: z.infer<typeof settingsInput>): Promise<void> {
  authorize(ctx, "settings:manage");
  const { reason, ...next } = input;
  await withTenant(ctx.organizationId, async (tx) => {
    const org = await readSettings(tx, ctx.organizationId, true);
    const material = (s: OrgSettings) => JSON.stringify([s.dailySendCap, s.contactFrequencyCapPerWeek, [...s.allowedMarkets].sort(), s.senderName, s.senderEmail, s.senderVerified, s.postalFooter]);
    // A new sender identity is unverified until verified again.
    const senderChanged = next.senderEmail !== org.settings.senderEmail;
    const settings: OrgSettings = { ...org.settings, ...next, senderVerified: senderChanged ? false : next.senderVerified };
    await tx.update(organizations).set({ settings }).where(eq(organizations.id, ctx.organizationId));
    if (material(settings) !== material(org.settings)) {
      const { campaigns } = await import("@/db/schema");
      const open = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.organizationId, ctx.organizationId), inArray(campaigns.status, ["in_review", "approved", "scheduled", "active", "paused"])));
      for (const c of open) await invalidateCampaign(tx, ctx, c.id, "Organization sending policy changed.");
    }
    await audit(tx, ctx, { action: "settings.updated", objectType: "organization", objectId: ctx.organizationId, reason });
  });
}

/* ── integrations ── */
export const INTEGRATIONS = [
  { provider: "mock_email", category: "email", displayName: "Mock email (simulated)" },
  { provider: "wikidata", category: "company_data", displayName: "Wikidata (public, free)" },
  { provider: "gdelt", category: "news_signals", displayName: "GDELT news headlines (public, free)" },
  { provider: "greenhouse", category: "hiring_signals", displayName: "Greenhouse public job boards (free)" },
  { provider: "newsroom", category: "news_signals", displayName: "Company newsroom feeds (free)" },
  { provider: "demo_directory", category: "company_data", displayName: "Fictional demo directory" },
  { provider: "csv_upload", category: "company_data", displayName: "CSV upload" },
  { provider: "llm", category: "ai", displayName: "Language model" },
  { provider: "production_email", category: "email", displayName: "Production email provider" },
  { provider: "crm", category: "crm", displayName: "CRM" },
  { provider: "calendar", category: "calendar", displayName: "Calendar" },
  { provider: "contact_data", category: "contact_data", displayName: "Licensed contact data" },
] as const;

const PUBLIC_DETAIL: Record<string, string> = {
  wikidata: "Company facts (CC0). Partial, community-maintained coverage.",
  gdelt: "Headline metadata only. Rate limited to one request per 5 seconds.",
  greenhouse: "Open roles from a company's own Greenhouse board, only when the board's name matches the company.",
  newsroom: "Items from the RSS/Atom feed a company advertises on its own site. Honours robots.txt; HTTPS and public addresses only.",
};

export function integrationState(provider: string): { status: "connected" | "not_configured"; mode: "live" | "simulated" | "unavailable"; detail: string } {
  const demo = env().DEMO_MODE;
  switch (provider) {
    case "mock_email":
      return { status: "connected", mode: "simulated", detail: "No message leaves this system." };
    case "demo_directory":
      return demo ? { status: "connected", mode: "simulated", detail: "Invented companies and people on .example domains." } : { status: "not_configured", mode: "unavailable", detail: "Disabled outside demo mode." };
    case "wikidata":
    case "gdelt":
    case "greenhouse":
    case "newsroom":
      return enabledPublicSources().includes(provider)
        ? { status: "connected", mode: "live", detail: PUBLIC_DETAIL[provider] ?? "Public source." }
        : { status: "not_configured", mode: "unavailable", detail: "Set PUBLIC_DATA_SOURCES to enable this free public source." };
    case "csv_upload":
      return { status: "connected", mode: "live", detail: "Upload files you have the right to use." };
    case "llm":
      return llm().name === "mock" ? { status: "connected", mode: "simulated", detail: "Offline rule-based generator. No data is sent to a model." } : { status: "connected", mode: "live", detail: `${llm().name} · ${llm().model}` };
    default:
      return { status: "not_configured", mode: "unavailable", detail: "Not implemented. Requires a vendor decision and agreement." };
  }
}

export async function listIntegrations(ctx: Ctx) {
  authorize(ctx, "data:read");
  const tested = await withTenant(ctx.organizationId, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.organizationId, ctx.organizationId)));
  return {
    items: INTEGRATIONS.map((i) => ({ ...i, ...integrationState(i.provider), lastTestedAt: tested.find((t) => t.provider === i.provider)?.lastTestedAt ?? null })),
    outboundAllowed: providerAllowed(emailProvider()),
    simulatedOnly: emailProvider().simulated,
  };
}

export async function testIntegration(ctx: Ctx, provider: string): Promise<{ detail: string }> {
  authorize(ctx, "integration:manage");
  const known = INTEGRATIONS.find((i) => i.provider === provider);
  if (!known) throw notFound("Integration");
  const state = integrationState(provider);
  if (state.status !== "connected") throw invalid(state.detail);
  await withTenant(ctx.organizationId, async (tx) => {
    const values = { status: state.status, mode: state.mode, lastTestedAt: new Date() };
    await tx.insert(integrationConnections).values({ organizationId: ctx.organizationId, ...known, ...values })
      .onConflictDoUpdate({ target: [integrationConnections.organizationId, integrationConnections.provider, integrationConnections.category], set: values });
    await audit(tx, ctx, { action: "integration.tested", details: { provider } });
  });
  return { detail: `Configuration check passed (${state.mode}).` };
}

/* ── audit log ── */
export const auditQuery = z.object({ action: z.string().max(80).optional(), before: z.iso.datetime().optional() });

export async function listAudit(ctx: Ctx, q: z.infer<typeof auditQuery>) {
  authorize(ctx, "audit:read");
  const size = 50;
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select({ entry: auditLogs, actor: users.displayName }).from(auditLogs).leftJoin(users, eq(users.id, auditLogs.actorUserId))
      .where(and(eq(auditLogs.organizationId, ctx.organizationId), q.action ? sql`${auditLogs.action} like ${`${q.action.replace(/[\\%_]/g, "\\$&")}%`}` : undefined, q.before ? lt(auditLogs.createdAt, new Date(q.before)) : undefined))
      .orderBy(desc(auditLogs.createdAt)).limit(size + 1);
    return { rows: rows.slice(0, size), next: rows.length > size ? rows[size - 1]!.entry.createdAt.toISOString() : null };
  });
}

/* ── saved views ── */
export const savedViewInput = z.object({ page: z.enum(["accounts", "signals", "leads", "contacts"]), name: z.string().trim().min(2).max(60), query: z.string().max(500).regex(/^[\w=&%+.\-]*$/, "Invalid filter string") });

export async function listViews(ctx: Ctx, page: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) => tx.select().from(savedViews).where(and(eq(savedViews.organizationId, ctx.organizationId), eq(savedViews.userId, ctx.userId), eq(savedViews.page, page))).orderBy(asc(savedViews.name)));
}

export async function saveView(ctx: Ctx, input: z.infer<typeof savedViewInput>): Promise<void> {
  authorize(ctx, "data:read");
  await withTenant(ctx.organizationId, (tx) =>
    tx.insert(savedViews).values({ organizationId: ctx.organizationId, userId: ctx.userId, ...input })
      .onConflictDoUpdate({ target: [savedViews.organizationId, savedViews.userId, savedViews.page, savedViews.name], set: { query: input.query } }).then(() => undefined));
}

/* ── maintenance (scheduled) ── */
export async function runMaintenance(organizationId: string, now = new Date()): Promise<{ expiredSignals: number; purgedReplies: number; purgedChats: number; inboxBackfilled: number }> {
  const result = await withTenant(organizationId, async (tx) => {
    const org = await readSettings(tx, organizationId);
    const expiredSignals = await expireSignals(tx, organizationId, now);
    const cutoff = new Date(now.getTime() - org.settings.replyRetentionDays * 86_400_000);
    const purged = await tx.update(replies).set({ bodyText: null, classification: null })
      .where(and(eq(replies.organizationId, organizationId), lt(replies.receivedAt, cutoff), sql`${replies.bodyText} is not null`)).returning({ id: replies.id });
    // Chat transcripts carry visitor personal data and have their own retention date, set when the session starts.
    const expired = await tx.update(chatSessions).set({ status: "deleted", visitorName: null, visitorEmail: null, companyName: null })
      .where(and(eq(chatSessions.organizationId, organizationId), lt(chatSessions.retentionExpiresAt, now), sql`${chatSessions.status} <> 'deleted'`)).returning({ id: chatSessions.id });
    if (expired.length) await tx.delete(chatMessages).where(and(eq(chatMessages.organizationId, organizationId), inArray(chatMessages.sessionId, expired.map((c) => c.id))));
    return { expiredSignals, purgedReplies: purged.length, purgedChats: expired.length };
  });
  return { ...result, inboxBackfilled: await syncRepliesToInbox(organizationId) };
}

export const allOrganizationIds = async (): Promise<string[]> => (await systemDb().select({ id: organizations.id }).from(organizations).where(eq(organizations.status, "active"))).map((o) => o.id);
export type { Role };
