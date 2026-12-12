import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, accountStatusEnum, audienceListMembers, audienceLists, intentTopics, type AudienceCriteria } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { toCsv } from "@/lib/csv";
import { conflict, invalid, notFound } from "@/lib/errors";
import { accountFilters } from "@/modules/accounts/service";
import { intentExists } from "@/modules/search/filter";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";

/** Guardrail on audience size: protects bulk sync/enrichment costs and request latency. */
export const MAX_AUDIENCE_MEMBERS = 5000;

export const criteriaSchema = z.object({
  q: z.string().trim().max(100).optional(), country: z.string().trim().length(2).optional(), industry: z.string().trim().max(100).optional(),
  status: z.enum(accountStatusEnum.enumValues).optional(), minScore: z.number().int().min(0).max(100).optional(),
  intentTopicId: z.uuid().optional(), minIntentScore: z.number().int().min(0).max(100).optional(), intentLookbackDays: z.number().int().min(1).max(365).optional(),
}).strict();

export const audienceInput = z.object({
  name: z.string().trim().min(2).max(120), description: z.string().trim().max(500).optional(),
  kind: z.enum(["static", "dynamic"]),
  criteria: criteriaSchema.default({}), accountIds: z.array(z.uuid()).max(MAX_AUDIENCE_MEMBERS).default([]),
}).superRefine((v, c) => {
  if (v.kind === "dynamic" && !Object.values(v.criteria).some((x) => x !== undefined)) c.addIssue({ code: "custom", path: ["criteria"], message: "A dynamic audience needs at least one criterion." });
});

async function matchingAccountIds(tx: Tx, organizationId: string, c: AudienceCriteria): Promise<string[]> {
  const where = accountFilters(organizationId, { q: c.q, country: c.country, industry: c.industry, status: c.status, minScore: c.minScore, limit: 1 });
  if (c.intentTopicId) where.push(intentExists(organizationId, sql`${accounts.id}`, c.intentTopicId, c.minIntentScore ?? 0, c.intentLookbackDays ?? 30));
  // minScore needs the score join used by accountFilters; keep this query self-contained.
  const rows = await tx.execute(sql`select ${accounts.id} as id from ${accounts}
    left join lead_score_snapshots on lead_score_snapshots.account_id = ${accounts.id} and lead_score_snapshots.is_latest = true
    where ${and(...where)} order by ${accounts.id} limit ${MAX_AUDIENCE_MEMBERS + 1}`);
  const ids = (rows as unknown as { rows?: { id: string }[] }).rows ?? (rows as unknown as { id: string }[]);
  if (ids.length > MAX_AUDIENCE_MEMBERS) throw invalid(`Criteria match more than ${MAX_AUDIENCE_MEMBERS} accounts. Narrow them.`);
  return ids.map((r) => r.id);
}

async function assertTopic(tx: Tx, organizationId: string, c: AudienceCriteria): Promise<void> {
  if (!c.intentTopicId) return;
  const [t] = await tx.select({ id: intentTopics.id }).from(intentTopics).where(and(eq(intentTopics.organizationId, organizationId), eq(intentTopics.id, c.intentTopicId)));
  if (!t) throw invalid("The selected intent topic does not exist in this workspace.");
}

async function recount(tx: Tx, audienceId: string, extra: Partial<typeof audienceLists.$inferInsert> = {}): Promise<number> {
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(audienceListMembers).where(eq(audienceListMembers.audienceId, audienceId));
  await tx.update(audienceLists).set({ memberCount: n, ...extra }).where(eq(audienceLists.id, audienceId));
  return n;
}

async function liveAccountIds(tx: Tx, organizationId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  return (await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt), inArray(accounts.id, ids)))).map((r) => r.id);
}

export async function createAudience(ctx: Ctx, input: z.infer<typeof audienceInput>) {
  authorize(ctx, "audience:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    if (input.kind === "dynamic" && !Object.values(input.criteria).some((x) => x !== undefined)) throw invalid("A dynamic audience needs at least one criterion.");
    await assertTopic(tx, org, input.criteria);
    const [row] = await tx.insert(audienceLists).values({
      organizationId: org, name: input.name, description: input.description, kind: input.kind,
      criteria: input.kind === "dynamic" ? input.criteria : {}, createdBy: ctx.userId,
    }).onConflictDoNothing().returning();
    if (!row) throw conflict("An audience with this name already exists.");
    const ids = input.kind === "dynamic" ? await matchingAccountIds(tx, org, input.criteria) : await liveAccountIds(tx, org, [...new Set(input.accountIds)]);
    if (input.kind === "static" && ids.length !== new Set(input.accountIds).size) throw invalid("Some accounts do not exist in this workspace.");
    if (ids.length) await tx.insert(audienceListMembers).values(ids.map((accountId) => ({ organizationId: org, audienceId: row.id, accountId, addedVia: input.kind === "dynamic" ? "rule" : "manual", addedBy: ctx.userId })));
    const memberCount = await recount(tx, row.id, { lastRefreshedAt: input.kind === "dynamic" ? new Date() : null });
    await audit(tx, ctx, { action: "audience.created", objectType: "audience", objectId: row.id, details: { kind: input.kind, members: memberCount } });
    return { ...row, memberCount };
  });
}

async function mustGet(tx: Tx, organizationId: string, id: string) {
  const [row] = await tx.select().from(audienceLists).where(and(eq(audienceLists.organizationId, organizationId), eq(audienceLists.id, id), isNull(audienceLists.archivedAt)));
  if (!row) throw notFound("Audience");
  return row;
}

/** Re-runs a dynamic audience's criteria and applies the difference. Returns what changed. */
export async function refreshAudience(ctx: Ctx, id: string) {
  authorize(ctx, "audience:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const audience = await mustGet(tx, org, id);
    if (audience.kind !== "dynamic") throw invalid("Only dynamic audiences can be refreshed.");
    const next = new Set(await matchingAccountIds(tx, org, audience.criteria));
    const current = new Set((await tx.select({ id: audienceListMembers.accountId }).from(audienceListMembers).where(eq(audienceListMembers.audienceId, id))).map((r) => r.id));
    const added = [...next].filter((x) => !current.has(x));
    const removed = [...current].filter((x) => !next.has(x));
    if (added.length) await tx.insert(audienceListMembers).values(added.map((accountId) => ({ organizationId: org, audienceId: id, accountId, addedVia: "rule", addedBy: ctx.userId })));
    if (removed.length) await tx.delete(audienceListMembers).where(and(eq(audienceListMembers.audienceId, id), inArray(audienceListMembers.accountId, removed)));
    const changed = added.length + removed.length > 0;
    const memberCount = await recount(tx, id, { lastRefreshedAt: new Date(), version: changed ? audience.version + 1 : audience.version });
    await audit(tx, ctx, { action: "audience.refreshed", objectType: "audience", objectId: id, details: { added: added.length, removed: removed.length } });
    return { added: added.length, removed: removed.length, memberCount };
  });
}

export async function addMembers(ctx: Ctx, id: string, accountIds: string[]) {
  authorize(ctx, "audience:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const audience = await mustGet(tx, org, id);
    if (audience.kind !== "static") throw invalid("Members of a dynamic audience are controlled by its criteria.");
    const unique = [...new Set(accountIds)];
    const live = await liveAccountIds(tx, org, unique);
    if (live.length !== unique.length) throw invalid("Some accounts do not exist in this workspace.");
    if (audience.memberCount + live.length > MAX_AUDIENCE_MEMBERS) throw invalid(`An audience can hold at most ${MAX_AUDIENCE_MEMBERS} accounts.`);
    await tx.insert(audienceListMembers).values(live.map((accountId) => ({ organizationId: org, audienceId: id, accountId, addedVia: "manual", addedBy: ctx.userId }))).onConflictDoNothing();
    const memberCount = await recount(tx, id, { version: audience.version + 1 });
    await audit(tx, ctx, { action: "audience.members_added", objectType: "audience", objectId: id, details: { requested: live.length } });
    return { memberCount };
  });
}

/** System-level add used by workflow actions; the caller has already authorised the workflow. Never touches dynamic audiences. */
export async function addAccountsFromWorkflow(organizationId: string, audienceId: string, accountIds: string[], via: string): Promise<{ added: number; memberCount: number }> {
  return withTenant(organizationId, async (tx) => {
    const audience = await mustGet(tx, organizationId, audienceId);
    if (audience.kind !== "static" || audience.archivedAt) throw invalid("Only an active static audience can receive accounts from a workflow.");
    const live = await liveAccountIds(tx, organizationId, [...new Set(accountIds)]);
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(audienceListMembers).where(and(eq(audienceListMembers.audienceId, audienceId), inArray(audienceListMembers.accountId, live)));
    const fresh = live.length - n;
    if (audience.memberCount + fresh > MAX_AUDIENCE_MEMBERS) throw invalid(`An audience can hold at most ${MAX_AUDIENCE_MEMBERS} accounts.`);
    if (fresh > 0) {
      await tx.insert(audienceListMembers).values(live.map((accountId) => ({ organizationId, audienceId, accountId, addedVia: via }))).onConflictDoNothing();
      return { added: fresh, memberCount: await recount(tx, audienceId, { version: audience.version + 1 }) };
    }
    return { added: 0, memberCount: audience.memberCount };
  });
}

export async function removeMember(ctx: Ctx, id: string, accountId: string) {
  authorize(ctx, "audience:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const audience = await mustGet(tx, ctx.organizationId, id);
    if (audience.kind !== "static") throw invalid("Members of a dynamic audience are controlled by its criteria.");
    await tx.delete(audienceListMembers).where(and(eq(audienceListMembers.audienceId, id), eq(audienceListMembers.accountId, accountId)));
    const memberCount = await recount(tx, id, { version: audience.version + 1 });
    await audit(tx, ctx, { action: "audience.member_removed", objectType: "audience", objectId: id, details: { accountId } });
    return { memberCount };
  });
}

export async function listAudiences(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) => tx.select().from(audienceLists)
    .where(and(eq(audienceLists.organizationId, ctx.organizationId), isNull(audienceLists.archivedAt))).orderBy(asc(audienceLists.name)));
}

export const memberQuery = z.object({ cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

export async function getAudience(ctx: Ctx, id: string, query: z.infer<typeof memberQuery> = { limit: 50 }) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const audience = await mustGet(tx, ctx.organizationId, id);
    const where = [eq(audienceListMembers.audienceId, id), eq(audienceListMembers.organizationId, ctx.organizationId), isNull(accounts.deletedAt)];
    if (query.cursor) where.push(gt(audienceListMembers.accountId, query.cursor));
    const rows = await tx.select({
      accountId: accounts.id, name: accounts.legalName, domain: accounts.primaryDomain, industry: accounts.industry, countryCode: accounts.countryCode,
      employeeBand: accounts.employeeBand, status: accounts.status, addedVia: audienceListMembers.addedVia, addedAt: audienceListMembers.addedAt,
    }).from(audienceListMembers).innerJoin(accounts, eq(accounts.id, audienceListMembers.accountId)).where(and(...where)).orderBy(asc(audienceListMembers.accountId)).limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    return { audience, members: page, nextCursor: rows.length > query.limit ? page.at(-1)!.accountId : null };
  });
}

/** Account-level export only: no personal contact data leaves through audiences in this milestone. */
export async function exportAudience(ctx: Ctx, id: string): Promise<string> {
  authorize(ctx, "export:create");
  return withTenant(ctx.organizationId, async (tx) => {
    const audience = await mustGet(tx, ctx.organizationId, id);
    const rows = await tx.select({ name: accounts.legalName, domain: accounts.primaryDomain, country: accounts.countryCode, industry: accounts.industry, band: accounts.employeeBand, status: accounts.status, via: audienceListMembers.addedVia })
      .from(audienceListMembers).innerJoin(accounts, eq(accounts.id, audienceListMembers.accountId))
      .where(and(eq(audienceListMembers.audienceId, id), isNull(accounts.deletedAt))).orderBy(asc(accounts.legalName)).limit(MAX_AUDIENCE_MEMBERS);
    await audit(tx, ctx, { action: "export.audience", objectType: "audience", objectId: id, details: { rows: rows.length, name: audience.name } });
    return toCsv(["Company", "Domain", "Country", "Industry", "Employee band", "Status", "Added via"], rows.map((r) => [r.name, r.domain, r.country, r.industry, r.band, r.status, r.via]));
  });
}
