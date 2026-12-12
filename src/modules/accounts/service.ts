import { and, asc, desc, eq, gt, ilike, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  accountContacts, accountFacts, accounts, accountSources, accountStatusEnum, audienceMembers, campaigns, contacts, duplicateCandidates,
  opportunities, scoreSnapshots, signals, users,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { parseCsv, toCsv } from "@/lib/csv";
import { hashObject } from "@/lib/crypto";
import { conflict, invalid, notFound } from "@/lib/errors";
import { dispatchEvent, drainRuns } from "@/modules/workflows/service";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { scoreAccount } from "@/modules/scoring/service";
import { normalizeDomain, normalizeName } from "./normalize";

export const accountInput = z.object({
  legalName: z.string().trim().min(2).max(200),
  domain: z.string().trim().max(200).optional(),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use a two-letter country code").optional(),
  industry: z.string().trim().max(100).optional(),
  employeeBand: z.string().trim().max(40).optional(),
  technologies: z.array(z.string().trim().min(1).max(60)).max(40).default([]),
});
export type AccountInput = z.infer<typeof accountInput>;

export type SourceMeta = { provider: string; externalRecordId?: string; sourceUrl?: string; usageNote: string; confidence: number; summary?: string; publishedAt?: Date };
export type UpsertOutcome = { outcome: "inserted" | "duplicate" | "review"; accountId: string };

/**
 * Inserts an account unless it duplicates one. An exact domain match attaches the new source to the existing
 * record without overwriting fields; a name-only match is queued for human review and never merged.
 */
export async function upsertAccount(tx: Tx, ctx: { organizationId: string; userId?: string }, input: AccountInput, source: SourceMeta): Promise<UpsertOutcome> {
  const org = ctx.organizationId;
  const domain = normalizeDomain(input.domain);
  if (input.domain && !domain) throw invalid("Domain is not valid.");
  const name = normalizeName(input.legalName);
  if (!name) throw invalid("Company name is not valid.");
  const addSource = (accountId: string) => tx.insert(accountSources).values({
    organizationId: org, accountId, provider: source.provider, externalRecordId: source.externalRecordId, sourceUrl: source.sourceUrl,
    usageNote: source.usageNote, confidence: source.confidence, summary: source.summary, publishedAt: source.publishedAt,
  }).onConflictDoNothing();

  if (domain) {
    const [same] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.organizationId, org), eq(accounts.primaryDomain, domain), isNull(accounts.deletedAt)));
    if (same) {
      await addSource(same.id);
      return { outcome: "duplicate", accountId: same.id };
    }
  }
  const [named] = await tx.select({ id: accounts.id, domain: accounts.primaryDomain }).from(accounts)
    .where(and(eq(accounts.organizationId, org), eq(accounts.normalizedName, name), isNull(accounts.deletedAt))).limit(1);
  if (named) {
    if (!domain && !named.domain) {
      await addSource(named.id);
      return { outcome: "duplicate", accountId: named.id };
    }
    const incoming: Record<string, string> = {};
    for (const [k, v] of Object.entries({ legalName: input.legalName, domain: domain ?? "", countryCode: input.countryCode ?? "", industry: input.industry ?? "", employeeBand: input.employeeBand ?? "", provider: source.provider })) if (v) incoming[k] = v;
    await tx.insert(duplicateCandidates).values({ organizationId: org, accountId: named.id, incoming, reason: "Same normalised name with a different or missing domain.", fingerprint: hashObject([named.id, name, domain]) }).onConflictDoNothing();
    return { outcome: "review", accountId: named.id };
  }
  const [row] = await tx.insert(accounts).values({
    organizationId: org, legalName: input.legalName, displayName: input.legalName, normalizedName: name, primaryDomain: domain,
    countryCode: input.countryCode, industry: input.industry, employeeBand: input.employeeBand, technologies: input.technologies,
    websiteUrl: domain ? `https://${domain}` : null, dataConfidence: source.confidence, createdBy: ctx.userId,
  }).returning({ id: accounts.id });
  await addSource(row!.id);
  return { outcome: "inserted", accountId: row!.id };
}

export async function createAccount(ctx: Ctx, input: AccountInput): Promise<UpsertOutcome> {
  authorize(ctx, "account:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const result = await upsertAccount(tx, ctx, input, { provider: "manual", usageNote: "Entered by a workspace user", confidence: 0.6 });
    if (result.outcome === "duplicate") throw conflict("An account with this domain or name already exists.");
    if (result.outcome === "inserted") await scoreAccount(tx, ctx.organizationId, result.accountId);
    await audit(tx, ctx, { action: "account.created", objectType: "account", objectId: result.accountId, details: { outcome: result.outcome } });
    return result;
  });
}

export type ImportReport = { total: number; inserted: number; duplicates: number; review: number; rejected: number; errors: { row: number; message: string }[]; committed: boolean };

const rowToInput = (r: Record<string, string>) => accountInput.safeParse({
  legalName: r.company || r.name || r.legal_name, domain: r.domain || r.website || undefined,
  countryCode: r.country || r.country_code || undefined, industry: r.industry || undefined,
  employeeBand: r.employee_band || r.employees || undefined,
  technologies: r.technologies ? r.technologies.split(/[;|]/).map((s) => s.trim()).filter(Boolean) : [],
});

class DryRun extends Error {
  constructor(readonly report: ImportReport) { super("dry run"); }
}

/** CSV import. With commit=false the same code runs and is rolled back, so the preview matches the real result. */
export async function importAccounts(ctx: Ctx, csv: string, commit: boolean): Promise<ImportReport> {
  authorize(ctx, "account:write");
  const rows = parseCsv(csv);
  try {
    return await withTenant(ctx.organizationId, async (tx) => {
      const report: ImportReport = { total: rows.length, inserted: 0, duplicates: 0, review: 0, rejected: 0, errors: [], committed: commit };
      for (const [i, row] of rows.entries()) {
        const parsed = rowToInput(row);
        const domainError = parsed.success && parsed.data.domain && !normalizeDomain(parsed.data.domain);
        if (!parsed.success || domainError) {
          report.rejected++;
          if (report.errors.length < 50) report.errors.push({ row: i + 2, message: parsed.success ? "domain: not valid" : parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
          continue;
        }
        const result = await upsertAccount(tx, ctx, parsed.data, { provider: "csv_upload", externalRecordId: `csv:${hashObject(row)}`, usageNote: "User-uploaded file", confidence: 0.5 });
        if (result.outcome === "inserted") {
          report.inserted++;
          await scoreAccount(tx, ctx.organizationId, result.accountId);
        } else if (result.outcome === "duplicate") report.duplicates++;
        else report.review++;
      }
      if (!commit) throw new DryRun(report);
      await audit(tx, ctx, { action: "account.imported", details: { total: report.total, inserted: report.inserted, rejected: report.rejected } });
      return report;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.report;
    throw error;
  }
}

export const accountQuery = z.object({
  q: z.string().trim().max(100).optional(),
  country: z.string().trim().max(2).optional(),
  industry: z.string().trim().max(100).optional(),
  status: z.enum(accountStatusEnum.enumValues).optional(),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type AccountQuery = z.infer<typeof accountQuery>;

const cursorSchema = z.tuple([z.number(), z.uuid()]);
export const encodeCursor = (v: [number, string]): string => Buffer.from(JSON.stringify(v)).toString("base64url");
export function decodeCursor(raw: string): [number, string] {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString()));
  } catch {
    throw invalid("Cursor is not valid.");
  }
}

export const scoreExpr = sql<number>`coalesce(${scoreSnapshots.totalScore}, -1)`;

export function accountFilters(organizationId: string, q: AccountQuery): SQL[] {
  const where: SQL[] = [eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt)];
  if (q.q) {
    const like = `%${q.q.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(or(ilike(accounts.legalName, like), ilike(accounts.primaryDomain, like))!);
  }
  if (q.country) where.push(eq(accounts.countryCode, q.country.toUpperCase()));
  if (q.industry) where.push(eq(accounts.industry, q.industry));
  if (q.status) where.push(eq(accounts.status, q.status));
  if (q.minScore !== undefined) where.push(sql`${scoreExpr} >= ${q.minScore}`);
  return where;
}

export const scoreJoin = and(eq(scoreSnapshots.accountId, accounts.id), eq(scoreSnapshots.isLatest, true));
export const listColumns = {
  id: accounts.id, name: accounts.legalName, domain: accounts.primaryDomain, countryCode: accounts.countryCode, industry: accounts.industry,
  employeeBand: accounts.employeeBand, status: accounts.status, lastResearchedAt: accounts.lastResearchedAt, ownerName: users.displayName,
  score: scoreSnapshots.totalScore, scoreLabel: scoreSnapshots.label, confidence: scoreSnapshots.confidence,
  signalCount: sql<number>`(select count(*)::int from buying_signals s where s.account_id = ${accounts}.id and s.status in ('accepted','pending_review'))`,
};

export async function listAccounts(ctx: Ctx, query: AccountQuery) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const where = accountFilters(ctx.organizationId, query);
    if (query.cursor) {
      const [score, id] = decodeCursor(query.cursor);
      where.push(or(lt(scoreExpr, score), and(sql`${scoreExpr} = ${score}`, gt(accounts.id, id)))!);
    }
    const rows = await tx.select(listColumns).from(accounts).leftJoin(scoreSnapshots, scoreJoin).leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(and(...where)).orderBy(desc(scoreExpr), asc(accounts.id)).limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const hasMore = rows.length > query.limit;
    return { rows: page, hasMore, nextCursor: hasMore && last ? encodeCursor([last.score ?? -1, last.id]) : null };
  });
}

export async function accountFacets(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select({ c: accounts.countryCode, i: accounts.industry }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), isNull(accounts.deletedAt)));
    const uniq = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => Boolean(v)))].sort();
    return { countries: uniq(rows.map((r) => r.c)), industries: uniq(rows.map((r) => r.i)) };
  });
}

export async function exportAccounts(ctx: Ctx, query: AccountQuery): Promise<string> {
  authorize(ctx, "export:create");
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select(listColumns).from(accounts).leftJoin(scoreSnapshots, scoreJoin).leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(and(...accountFilters(ctx.organizationId, query))).orderBy(desc(scoreExpr), asc(accounts.id)).limit(2000);
    await audit(tx, ctx, { action: "export.accounts", details: { rows: rows.length } });
    return toCsv(["Company", "Domain", "Country", "Industry", "Employee band", "Status", "Score", "Label"],
      rows.map((r) => [r.name, r.domain, r.countryCode, r.industry, r.employeeBand, r.status, r.score, r.scoreLabel]));
  });
}

export async function getAccount(ctx: Ctx, id: string) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [account] = await tx.select().from(accounts).where(and(eq(accounts.organizationId, org), eq(accounts.id, id), isNull(accounts.deletedAt)));
    if (!account) throw notFound("Account");
    const sources = await tx.select().from(accountSources).where(and(eq(accountSources.organizationId, org), eq(accountSources.accountId, id))).orderBy(desc(accountSources.retrievedAt));
    const facts = await tx.select().from(accountFacts).where(and(eq(accountFacts.organizationId, org), eq(accountFacts.accountId, id))).orderBy(asc(accountFacts.factKey));
    const people = await tx.select({ id: contacts.id, name: contacts.fullName, jobTitle: contacts.jobTitle, verification: contacts.verificationStatus, confidence: contacts.confidence })
      .from(accountContacts).innerJoin(contacts, eq(contacts.id, accountContacts.contactId)).where(and(eq(accountContacts.organizationId, org), eq(accountContacts.accountId, id), isNull(contacts.deletedAt)));
    const signalRows = await tx.select().from(signals).where(and(eq(signals.organizationId, org), eq(signals.accountId, id))).orderBy(desc(signals.detectedAt));
    const scores = await tx.select().from(scoreSnapshots).where(and(eq(scoreSnapshots.organizationId, org), eq(scoreSnapshots.accountId, id))).orderBy(desc(scoreSnapshots.createdAt)).limit(10);
    const activity = await tx.selectDistinct({ id: campaigns.id, name: campaigns.name, status: campaigns.status }).from(audienceMembers)
      .innerJoin(campaigns, eq(campaigns.id, audienceMembers.campaignId)).where(and(eq(audienceMembers.organizationId, org), eq(audienceMembers.accountId, id)));
    const opps = await tx.select().from(opportunities).where(and(eq(opportunities.organizationId, org), eq(opportunities.accountId, id)));
    return { account, sources, facts, contacts: people, signals: signalRows, scores, latestScore: scores.find((s) => s.isLatest) ?? null, campaigns: activity, opportunities: opps };
  });
}

export async function setAccountStatus(ctx: Ctx, id: string, status: (typeof accountStatusEnum.enumValues)[number], reason: string): Promise<void> {
  authorize(ctx, "account:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [before] = await tx.select({ status: accounts.status }).from(accounts).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, id))).for("update");
    if (!before) throw notFound("Account");
    await tx.update(accounts).set({ status }).where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, id)));
    await scoreAccount(tx, ctx.organizationId, id);
    await audit(tx, ctx, { action: "account.status_changed", objectType: "account", objectId: id, reason, details: { status } });
    if (before.status !== status) await dispatchEvent(tx, ctx.organizationId, { trigger: "account_status_changed", accountId: id, refId: `${id}:${before.status}>${status}:${Date.now()}`, summary: `Status ${before.status} to ${status}`, fromStatus: before.status, toStatus: status });
  });
  await drainRuns(ctx.organizationId); // after commit; failures are recorded on the run and never undo the change
}

export async function listDuplicates(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ candidate: duplicateCandidates, accountName: accounts.legalName, accountDomain: accounts.primaryDomain }).from(duplicateCandidates)
      .innerJoin(accounts, eq(accounts.id, duplicateCandidates.accountId))
      .where(and(eq(duplicateCandidates.organizationId, ctx.organizationId), inArray(duplicateCandidates.status, ["pending"]))).limit(50));
}

export async function resolveDuplicate(ctx: Ctx, id: string, decision: "keep_separate" | "same_company"): Promise<void> {
  authorize(ctx, "account:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const [c] = await tx.select().from(duplicateCandidates).where(and(eq(duplicateCandidates.organizationId, ctx.organizationId), eq(duplicateCandidates.id, id), eq(duplicateCandidates.status, "pending"))).for("update");
    if (!c) throw notFound("Duplicate candidate");
    const i = c.incoming;
    if (decision === "keep_separate") {
      const [row] = await tx.insert(accounts).values({
        organizationId: ctx.organizationId, legalName: i.legalName!, displayName: i.legalName!, normalizedName: normalizeName(i.legalName!), primaryDomain: i.domain ?? null,
        countryCode: i.countryCode, industry: i.industry, employeeBand: i.employeeBand, createdBy: ctx.userId,
      }).returning({ id: accounts.id });
      await tx.insert(accountSources).values({ organizationId: ctx.organizationId, accountId: row!.id, provider: i.provider ?? "csv_upload", usageNote: "Reviewed duplicate candidate", confidence: 0.5 });
      await scoreAccount(tx, ctx.organizationId, row!.id);
    } else {
      // Existing values are preserved; the alternative is recorded as a conflicting source.
      await tx.insert(accountSources).values({ organizationId: ctx.organizationId, accountId: c.accountId, provider: i.provider ?? "csv_upload", usageNote: "Confirmed as the same company", summary: `Alternative record: ${Object.entries(i).map(([k, v]) => `${k}=${v}`).join(", ")}`, confidence: 0.5 });
    }
    await tx.update(duplicateCandidates).set({ status: decision, reviewedBy: ctx.userId, reviewedAt: new Date() }).where(eq(duplicateCandidates.id, id));
    await audit(tx, ctx, { action: "account.duplicate_resolved", objectType: "account", objectId: c.accountId, details: { decision } });
  });
}
