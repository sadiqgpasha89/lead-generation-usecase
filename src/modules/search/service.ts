import { and, asc, desc, eq, gt, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { accountContacts, accounts, contacts, scoreSnapshots, users } from "@/db/schema";
import { withTenant } from "@/db/tenant";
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
