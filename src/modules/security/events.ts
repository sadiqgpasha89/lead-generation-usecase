import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import { auditLogs, authEvents, memberships, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { toCsv } from "@/lib/csv";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/**
 * One timeline of security-relevant events for an organization, from two sources:
 *  - the organization's audit log, filtered to a fixed list of security actions (access, policy, integration and privacy changes);
 *  - sign-in events (successful and failed sign-ins, sessions ended by policy) for people who are members of this organization.
 * Failed sign-ins are attributed only when the address belongs to a member; attempts against unknown addresses are kept globally for
 * abuse analysis but are never shown to an organization. Events are retained for 180 days (sign-in events) or as long as the audit log.
 */
export const CATEGORIES = {
  signin: "Sign-ins and sessions",
  access: "Access changes (users, SSO, SCIM, two-factor)",
  policy: "Policy and settings",
  privacy: "Privacy and retention",
} as const;
export type Category = keyof typeof CATEGORIES;

const AUDIT_PREFIXES: Record<Exclude<Category, "signin">, string[]> = {
  access: ["user.", "sso.", "scim.", "mfa.", "auth.", "workflow.approval", "workflow.action_"],
  policy: ["security.", "alerts.", "settings.", "crm.connected", "crm.disconnected", "integration.", "enrichment.budget", "kill_switch", "outbound."],
  privacy: ["privacy.", "retention."],
};
const SIGNIN_LABEL: Record<string, string> = { sign_in_succeeded: "Signed in", sign_in_failed: "Failed sign-in", session_ended_idle: "Signed out after inactivity", session_ended_max_age: "Session reached its time limit" };

export const eventsQuery = z.object({
  category: z.enum(["signin", "access", "policy", "privacy"]).optional(), days: z.coerce.number().int().min(1).max(180).default(30),
  before: z.iso.datetime().optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type SecurityEvent = { at: Date; category: Category; label: string; actor: string | null; subject: string | null; outcome: string; detail: string | null; network: string | null };

const like = (p: string) => `${p.replace(/[\\%_]/g, "\\$&")}%`;

async function collect(ctx: Ctx, q: z.infer<typeof eventsQuery>, size: number): Promise<SecurityEvent[]> {
  const since = new Date(Date.now() - q.days * 86_400_000);
  const before = q.before ? new Date(q.before) : undefined;
  const out: SecurityEvent[] = [];
  const auditCats = (Object.keys(AUDIT_PREFIXES) as (keyof typeof AUDIT_PREFIXES)[]).filter((c) => !q.category || q.category === c);
  if (auditCats.length) {
    const prefixes = auditCats.flatMap((c) => AUDIT_PREFIXES[c].map((p) => [c, p] as const));
    const rows = await withTenant(ctx.organizationId, (tx) => tx.select({ a: auditLogs, who: users.displayName }).from(auditLogs).leftJoin(users, eq(users.id, auditLogs.actorUserId))
      .where(and(eq(auditLogs.organizationId, ctx.organizationId), gte(auditLogs.createdAt, since), before ? lt(auditLogs.createdAt, before) : undefined,
        or(...prefixes.map(([, p]) => sql`${auditLogs.action} like ${like(p)}`))))
      .orderBy(desc(auditLogs.createdAt)).limit(size));
    for (const { a, who } of rows) {
      const cat = prefixes.find(([, p]) => a.action.startsWith(p))![0];
      out.push({ at: a.createdAt, category: cat, label: a.action, actor: who ?? (a.actorType === "user" ? null : a.actorType), subject: a.objectType, outcome: a.outcome, detail: a.reason ?? null, network: null });
    }
  }
  if (!q.category || q.category === "signin") {
    const rows = await systemDb().select({ e: authEvents, name: users.displayName }).from(authEvents)
      .innerJoin(users, eq(users.authSubject, authEvents.authSubject))
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.organizationId, ctx.organizationId)))
      .where(and(gte(authEvents.at, since), before ? lt(authEvents.at, before) : undefined))
      .orderBy(desc(authEvents.at)).limit(size);
    for (const { e, name } of rows) out.push({ at: e.at, category: "signin", label: SIGNIN_LABEL[e.kind] ?? e.kind, actor: null, subject: name ?? "Member", outcome: e.kind === "sign_in_failed" ? "failure" : "success", detail: e.detail, network: e.networkPrefix });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}

export async function listSecurityEvents(ctx: Ctx, q: z.infer<typeof eventsQuery>) {
  authorize(ctx, "audit:read");
  const all = await collect(ctx, q, q.limit + 1);
  const page = all.slice(0, q.limit);
  return { events: page, next: all.length > q.limit ? page.at(-1)!.at.toISOString() : null };
}

export const MAX_EXPORT = 5000;

/** CSV of the timeline for a period. Audited, with the row count. */
export async function exportSecurityEvents(ctx: Ctx, q: z.infer<typeof eventsQuery>): Promise<string> {
  authorize(ctx, "audit:read");
  authorize(ctx, "export:create");
  const events = (await collect(ctx, { ...q, before: undefined }, MAX_EXPORT)).slice(0, MAX_EXPORT);
  await withTenant(ctx.organizationId, (tx) => audit(tx, ctx, { action: "export.security_events", objectType: "security_events", details: { rows: events.length, days: q.days, category: q.category ?? "all", truncated: events.length === MAX_EXPORT } }));
  return toCsv(["Time (UTC)", "Category", "Event", "By", "About", "Outcome", "Note", "Network"], events.map((e) => [e.at.toISOString(), CATEGORIES[e.category], e.label, e.actor, e.subject, e.outcome, e.detail, e.network]));
}

/** Sign-in failures per member over the last day: a cheap signal for guessing attacks on accounts of this organization. */
export async function recentFailures(ctx: Ctx, hours = 24): Promise<{ person: string; failures: number }[]> {
  authorize(ctx, "audit:read");
  const since = new Date(Date.now() - hours * 3_600_000);
  const rows = await systemDb().select({ person: users.displayName, n: sql<number>`count(*)::int` }).from(authEvents)
    .innerJoin(users, eq(users.authSubject, authEvents.authSubject))
    .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.organizationId, ctx.organizationId)))
    .where(and(eq(authEvents.kind, "sign_in_failed"), gte(authEvents.at, since))).groupBy(users.id, users.displayName).orderBy(desc(sql`count(*)`)).limit(10);
  return rows.map((r) => ({ person: r.person ?? "Member", failures: r.n })).filter((r) => r.failures >= 3);
}
