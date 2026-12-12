import { createHash } from "node:crypto";
import type { PgColumn } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, gt, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { accountContacts, accounts, contacts, scoreSnapshots, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { toCsv } from "@/lib/csv";
import { audit } from "@/modules/audit/service";
import { decodeCursor, encodeCursor, listColumns, scoreExpr, scoreJoin } from "@/modules/accounts/service";
import { maskEmail } from "@/modules/contacts/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";
import { compileFilter, filterSchema } from "./filter";

export const companySearchInput = z.object({ filter: filterSchema.optional(), cursor: z.string().max(200).optional(), limit: z.number().int().min(1).max(100).default(25) });
export const peopleSearchInput = z.object({ filter: filterSchema.optional(), page: z.number().int().min(1).max(200).default(1), limit: z.number().int().min(1).max(100).default(25) });

/** Nested AND/OR/NOT company search ordered by fit score. Same visibility rules as the Accounts list. */
export async function searchCompanies(ctx: Ctx, input: z.infer<typeof companySearchInput>) {
  authorize(ctx, "data:read");
  const compiled = compileFilter("accounts", ctx.organizationId, input.filter, { canReadPii: can(ctx.role, "contact:read_pii") });
  return withTenant(ctx.organizationId, async (tx) => {
    const base: SQL[] = [eq(accounts.organizationId, ctx.organizationId), isNull(accounts.deletedAt)];
    if (compiled) base.push(compiled);
    const where = [...base];
    if (input.cursor) {
      const [score, id] = decodeCursor(input.cursor);
      where.push(or(lt(scoreExpr, score), and(sql`${scoreExpr} = ${score}`, gt(accounts.id, id)))!);
    }
    const rows = await tx.select(listColumns).from(accounts).leftJoin(scoreSnapshots, scoreJoin).leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(and(...where)).orderBy(desc(scoreExpr), asc(accounts.id)).limit(input.limit + 1);
    const page = rows.slice(0, input.limit);
    const hasMore = rows.length > input.limit;
    let total: number | null = null;
    if (!input.cursor) [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(accounts).where(and(...base)) as [{ total: number }];
    return { rows: page, total, nextCursor: hasMore ? encodeCursor([page.at(-1)!.score ?? -1, page.at(-1)!.id]) : null };
  });
}

/** People search. Personal fields are masked for roles without contact:read_pii, and PII fields cannot be filtered on. */
export async function searchPeople(ctx: Ctx, input: z.infer<typeof peopleSearchInput>) {
  authorize(ctx, "data:read");
  const pii = can(ctx.role, "contact:read_pii");
  const compiled = compileFilter("contacts", ctx.organizationId, input.filter, { canReadPii: pii });
  return withTenant(ctx.organizationId, async (tx) => {
    const base: SQL[] = [eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)];
    if (compiled) base.push(compiled);
    const from = () => tx.select({
      id: contacts.id, name: contacts.fullName, email: contacts.businessEmail, jobTitle: contacts.jobTitle, seniority: contacts.seniority, department: contacts.department,
      countryCode: contacts.countryCode, verification: contacts.verificationStatus, confidence: contacts.confidence, lastVerifiedAt: contacts.lastVerifiedAt,
      accountId: accounts.id, accountName: accounts.legalName,
      suppressed: sql<boolean>`exists (select 1 from suppression_entries s where s.contact_id = ${contacts}.id)`,
    }).from(contacts)
      .leftJoin(accountContacts, and(eq(accountContacts.contactId, contacts.id), eq(accountContacts.relationshipType, "employee")))
      .leftJoin(accounts, eq(accounts.id, accountContacts.accountId));
    const rows = await from().where(and(...base)).orderBy(asc(contacts.fullName), asc(contacts.id)).limit(input.limit + 1).offset((input.page - 1) * input.limit);
    let total: number | null = null;
    if (input.page === 1) [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(contacts)
      .leftJoin(accountContacts, and(eq(accountContacts.contactId, contacts.id), eq(accountContacts.relationshipType, "employee")))
      .leftJoin(accounts, eq(accounts.id, accountContacts.accountId)).where(and(...base)) as [{ total: number }];
    return {
      rows: rows.slice(0, input.limit).map((r) => ({ ...r, email: pii ? r.email : maskEmail(r.email), name: pii ? r.name : `${r.name.split(" ")[0]} •••` })),
      total, hasMore: rows.length > input.limit,
    };
  });
}

/* ───── export and facets (M10) ───── */
export const MAX_EXPORT_ROWS = 5_000;
const filterHash = (filter: unknown): string => createHash("sha256").update(JSON.stringify(filter ?? null)).digest("hex").slice(0, 16);

/** Account-level CSV of everything a search matches (up to 5,000 rows). No personal data. Audited with row count and a hash of the filter. */
export async function exportCompanies(ctx: Ctx, filter: z.infer<typeof filterSchema> | undefined): Promise<string> {
  authorize(ctx, "export:create");
  const compiled = compileFilter("accounts", ctx.organizationId, filter, { canReadPii: can(ctx.role, "contact:read_pii") });
  return withTenant(ctx.organizationId, async (tx) => {
    const where = and(eq(accounts.organizationId, ctx.organizationId), isNull(accounts.deletedAt), compiled);
    const rows = await tx.select(listColumns).from(accounts).leftJoin(scoreSnapshots, scoreJoin).leftJoin(users, eq(users.id, accounts.ownerUserId)).where(where).orderBy(desc(scoreExpr), asc(accounts.id)).limit(MAX_EXPORT_ROWS);
    await audit(tx, ctx, { action: "export.search_companies", objectType: "search", details: { rows: rows.length, truncated: rows.length === MAX_EXPORT_ROWS, filter: filterHash(filter) } });
    return toCsv(["Company", "Domain", "Country", "Industry", "Employee band", "Status", "Fit score", "Owner"], rows.map((r) => [r.name, r.domain, r.countryCode, r.industry, r.employeeBand, r.status, r.score, r.ownerName]));
  });
}

export const peopleExportInput = z.object({ filter: filterSchema.optional(), reason: z.string().trim().min(3, "Give a reason for exporting personal data").max(300) });

/**
 * People CSV. Personal data leaves the system, so: it needs both export and personal-data permissions, a stated reason, and it is audited.
 * Suppressed people (workspace or global suppression, by contact, email or domain) and people without a business email are never included.
 */
export async function exportPeople(ctx: Ctx, input: z.infer<typeof peopleExportInput>): Promise<string> {
  authorize(ctx, "export:create");
  authorize(ctx, "contact:read_pii");
  const compiled = compileFilter("contacts", ctx.organizationId, input.filter, { canReadPii: true });
  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select({
      name: contacts.fullName, email: contacts.businessEmail, jobTitle: contacts.jobTitle, seniority: contacts.seniority, department: contacts.department, country: contacts.countryCode,
      verification: contacts.verificationStatus, lastVerifiedAt: contacts.lastVerifiedAt, account: accounts.legalName,
    }).from(contacts)
      .leftJoin(accountContacts, and(eq(accountContacts.contactId, contacts.id), eq(accountContacts.relationshipType, "employee")))
      .leftJoin(accounts, eq(accounts.id, accountContacts.accountId))
      .where(and(
        eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt), sql`${contacts.businessEmail} is not null`, compiled,
        sql`not exists (select 1 from suppression_entries s where s.organization_id = ${ctx.organizationId} and (s.contact_id = contacts.id or s.email_hash = encode(sha256(convert_to(lower(contacts.business_email), 'UTF8')), 'hex') or s.domain = split_part(lower(contacts.business_email), '@', 2)))`,
        sql`not exists (select 1 from global_suppressions g where g.email_hash = encode(sha256(convert_to(lower(contacts.business_email), 'UTF8')), 'hex') or g.domain = split_part(lower(contacts.business_email), '@', 2))`,
      )).orderBy(asc(contacts.fullName), asc(contacts.id)).limit(MAX_EXPORT_ROWS);
    await audit(tx, ctx, { action: "export.search_people", objectType: "search", reason: input.reason, details: { rows: rows.length, truncated: rows.length === MAX_EXPORT_ROWS, filter: filterHash(input.filter) } });
    return toCsv(["Name", "Business email", "Job title", "Seniority", "Department", "Country", "Verification", "Last verified", "Company"],
      rows.map((r) => [r.name, r.email, r.jobTitle, r.seniority, r.department, r.country, r.verification, r.lastVerifiedAt?.toISOString().slice(0, 10), r.account]));
  });
}

export type Facet = { key: string; label: string; values: { value: string; count: number }[] };
const TOP = 10;

/** Counts of the matching set by a few attributes, so a search can be narrowed without guessing values. Same visibility rules as search. */
export async function companyFacets(ctx: Ctx, filter: z.infer<typeof filterSchema> | undefined): Promise<Facet[]> {
  authorize(ctx, "data:read");
  const compiled = compileFilter("accounts", ctx.organizationId, filter, { canReadPii: can(ctx.role, "contact:read_pii") });
  return withTenant(ctx.organizationId, async (tx) => {
    const where = and(eq(accounts.organizationId, ctx.organizationId), isNull(accounts.deletedAt), compiled);
    const by = async (key: string, label: string, col: SQL | PgColumn): Promise<Facet> => {
      const rows = await tx.select({ v: sql<string | null>`${col}::text`, n: sql<number>`count(*)::int` }).from(accounts).where(where).groupBy(sql`${col}`).orderBy(sql`count(*) desc`, sql`${col}::text asc`).limit(TOP);
      return { key, label, values: rows.filter((r) => r.v).map((r) => ({ value: r.v!, count: r.n })) };
    };
    return [await by("country", "Country", accounts.countryCode), await by("industry", "Industry", accounts.industry), await by("employeeBand", "Employee band", accounts.employeeBand), await by("status", "Status", accounts.status)];
  });
}

export async function peopleFacets(ctx: Ctx, filter: z.infer<typeof filterSchema> | undefined): Promise<Facet[]> {
  authorize(ctx, "data:read");
  const compiled = compileFilter("contacts", ctx.organizationId, filter, { canReadPii: can(ctx.role, "contact:read_pii") });
  return withTenant(ctx.organizationId, async (tx) => {
    const where = and(eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt), compiled);
    const by = async (key: string, label: string, col: PgColumn): Promise<Facet> => {
      const rows = await tx.select({ v: sql<string | null>`${col}::text`, n: sql<number>`count(*)::int` }).from(contacts)
        .leftJoin(accountContacts, and(eq(accountContacts.contactId, contacts.id), eq(accountContacts.relationshipType, "employee")))
        .leftJoin(accounts, eq(accounts.id, accountContacts.accountId)).where(where).groupBy(col).orderBy(sql`count(*) desc`, sql`${col}::text asc`).limit(TOP);
      return { key, label, values: rows.filter((r) => r.v).map((r) => ({ value: r.v!, count: r.n })) };
    };
    return [await by("seniority", "Seniority", contacts.seniority), await by("department", "Department", contacts.department), await by("country", "Country", contacts.countryCode), await by("verification", "Verification", contacts.verificationStatus)];
  });
}
