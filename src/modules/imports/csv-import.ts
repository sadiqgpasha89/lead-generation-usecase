import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { accounts, serviceOfferings, verificationEnum } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { parseCsv } from "@/lib/csv";
import { hashObject } from "@/lib/crypto";
import { invalid } from "@/lib/errors";
import { normalizeDomain } from "@/modules/accounts/normalize";
import { audit } from "@/modules/audit/service";
import { upsertContact } from "@/modules/contacts/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { isPersonalEmail } from "@/modules/governance/eligibility";
import { scoreAccount } from "@/modules/scoring/service";
import { ingestSignal, SIGNAL_TYPES } from "@/modules/signals/service";

export type RowError = { row: number; message: string };
export type ImportSummary = { total: number; inserted: number; duplicates: number; rejected: number; errors: RowError[]; committed: boolean };

class DryRun extends Error {
  constructor(readonly report: ImportSummary) { super("dry run"); }
}

/** Runs the import in one transaction; with commit=false it is rolled back so the preview equals the real outcome. */
async function runImport(ctx: Ctx, rows: Record<string, string>[], commit: boolean, auditAction: string, handle: (tx: Tx, row: Record<string, string>, report: ImportSummary) => Promise<"inserted" | "duplicate">): Promise<ImportSummary> {
  try {
    return await withTenant(ctx.organizationId, async (tx) => {
      const report: ImportSummary = { total: rows.length, inserted: 0, duplicates: 0, rejected: 0, errors: [], committed: commit };
      for (const [i, row] of rows.entries()) {
        try {
          // A savepoint per row: one bad row must not abort the whole import.
          const outcome = await tx.transaction((inner) => handle(inner as unknown as Tx, row, report));
          if (outcome === "inserted") report.inserted++;
          else report.duplicates++;
        } catch (error) {
          report.rejected++;
          if (report.errors.length < 50) report.errors.push({ row: i + 2, message: error instanceof Error ? error.message : "Row could not be imported" });
        }
      }
      if (!commit) throw new DryRun(report);
      await audit(tx, ctx, { action: auditAction, details: { total: report.total, inserted: report.inserted, rejected: report.rejected } });
      return report;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.report;
    throw error;
  }
}

async function accountByDomain(tx: Tx, organizationId: string, raw: string | undefined): Promise<{ id: string; countryCode: string | null }> {
  const domain = normalizeDomain(raw);
  if (!domain) throw invalid("company_domain is missing or not a valid domain");
  const [a] = await tx.select({ id: accounts.id, countryCode: accounts.countryCode }).from(accounts)
    .where(and(eq(accounts.organizationId, organizationId), eq(accounts.primaryDomain, domain), isNull(accounts.deletedAt)));
  if (!a) throw invalid(`No account with domain ${domain}. Import the account first.`);
  return a;
}

/* ───── contacts ───── */
const contactRow = z.object({
  full_name: z.string().trim().min(2, "full_name is required").max(120),
  email: z.string().trim().toLowerCase().max(200).optional().transform((v) => v || undefined),
  job_title: z.string().trim().max(120).optional().transform((v) => v || undefined),
  seniority: z.string().trim().max(60).optional().transform((v) => v || undefined),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "country must be a two-letter code").optional().or(z.literal("")).transform((v) => v || undefined),
  source: z.string().trim().min(5, "source is required: say where this contact came from").max(300),
  verification: z.string().trim().toLowerCase().optional(),
});

export const CONTACT_CSV_HELP = "company_domain, full_name, email, job_title, seniority, country, source (required), verification (provider_reported or blank)";

/**
 * Imports business contacts the organization already has the right to hold (a CRM export, a licensed provider export,
 * contacts met in person). Every row must say where it came from. Contacts arrive "unverified" unless the file states
 * they are provider reported; "verified" is never accepted from a file. No lawful basis is recorded: a reviewer does that.
 */
export async function importContacts(ctx: Ctx, csv: string, commit: boolean): Promise<ImportSummary> {
  authorize(ctx, "contact:write");
  const rows = parseCsv(csv);
  return runImport(ctx, rows, commit, "contact.imported", async (tx, raw, report) => {
    void report;
    const parsed = contactRow.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const r = parsed.data;
    if (r.email && !z.email().safeParse(r.email).success) throw invalid("email is not a valid address");
    if (r.email && isPersonalEmail(r.email)) throw invalid("personal email addresses are not collected");
    const account = await accountByDomain(tx, ctx.organizationId, raw.company_domain);
    const verification = (r.verification === "provider_reported" ? "provider_reported" : "unverified") satisfies (typeof verificationEnum.enumValues)[number];
    const result = await upsertContact(tx, ctx.organizationId, account.id,
      { fullName: r.full_name, businessEmail: r.email, jobTitle: r.job_title, seniority: r.seniority, countryCode: r.country ?? account.countryCode ?? undefined, verification, confidence: verification === "provider_reported" ? 0.7 : 0.4 },
      { provider: "csv_upload", externalRecordId: `csv:${hashObject(raw)}`, usageNote: r.source });
    if (result.created) await scoreAccount(tx, ctx.organizationId, account.id);
    return result.created ? "inserted" : "duplicate";
  });
}

/* ───── signals ───── */
const signalRow = z.object({
  type: z.enum(SIGNAL_TYPES),
  title: z.string().trim().min(5, "title is required").max(200),
  summary: z.string().trim().min(10, "summary is required").max(1000),
  source_name: z.string().trim().min(2, "source_name is required").max(120),
  source_url: z.url({ protocol: /^https?$/ }).max(500),
  published: z.coerce.date(),
  services: z.string().trim().min(1, "services is required: service codes separated by ;"),
});

export const SIGNAL_CSV_HELP = `company_domain, type (${SIGNAL_TYPES.join(", ")}), title, summary, source_name, source_url, published (YYYY-MM-DD), services (service codes separated by ;)`;

/** Imports buying signals you found yourself. Every row needs a source URL and date, and lands in the review queue. */
export async function importSignals(ctx: Ctx, csv: string, commit: boolean): Promise<ImportSummary> {
  authorize(ctx, "account:write");
  const rows = parseCsv(csv);
  const services = await withTenant(ctx.organizationId, (tx) => tx.select({ id: serviceOfferings.id, code: serviceOfferings.code }).from(serviceOfferings).where(eq(serviceOfferings.organizationId, ctx.organizationId)));
  return runImport(ctx, rows, commit, "signal.imported", async (tx, raw) => {
    const parsed = signalRow.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const r = parsed.data;
    if (r.published.getTime() > Date.now() + 86_400_000) throw invalid("published is in the future");
    const account = await accountByDomain(tx, ctx.organizationId, raw.company_domain);
    const codes = r.services.split(/[;|]/).map((c) => c.trim()).filter(Boolean);
    const ids = services.filter((s) => codes.includes(s.code)).map((s) => s.id);
    if (!ids.length) throw invalid(`none of the service codes match a service (${services.map((s) => s.code).join(", ") || "no services defined yet"})`);
    const result = await ingestSignal(tx, ctx.organizationId, {
      accountId: account.id, signalType: r.type, title: r.title, neutralSummary: r.summary, eventDate: r.published, confidence: 0.6, strength: 0.6, relevantServiceIds: ids,
      evidence: [{ sourceType: "user_upload", sourceName: r.source_name, sourceUrl: r.source_url, publishedAt: r.published, shortSummary: r.summary, confidence: 0.6, usageNote: "Supplied by a workspace user" }],
    });
    return result.created ? "inserted" : "duplicate";
  });
}
