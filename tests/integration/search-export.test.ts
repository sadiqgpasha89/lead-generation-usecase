import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { auditLogs } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount } from "@/modules/accounts/service";
import { createContact } from "@/modules/contacts/service";
import { addGlobalSuppression, addManualSuppression } from "@/modules/governance/suppression";
import { companyFacets, exportCompanies, exportPeople, peopleFacets, searchCompanies } from "@/modules/search/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const reason = "Quarterly outreach planning";

async function fixture() {
  const marketer = await org.as("marketer");
  const tag = uniq();
  const industry = `Ind-${tag}`;
  const mk = (n: string, country: string) => createAccount(marketer, { legalName: `${n} ${tag}`, domain: `${n.toLowerCase()}-${tag}.example`, industry, countryCode: country, technologies: [] });
  const a = await mk("Alpha", "IN"), b = await mk("Beta", "IN"), c = await mk("Gamma", "AE");
  const person = (acc: { accountId: string }, name: string, email: string | undefined, title = "Head of Data") =>
    createContact(marketer, { accountId: acc.accountId, fullName: `${name}${tag}`, jobTitle: title, businessEmail: email, sourceNote: "Entered in test" });
  const ok = await person(a, "Okay", `ok@alpha-${tag}.example`);
  const optedOut = await person(a, "Optout", `out@alpha-${tag}.example`);
  const noEmail = await person(b, "Noemail", undefined);
  const globalBlocked = await person(c, "Blocked", `x@blocked-${tag}.example`);
  const evil = await person(c, "Evil", `evil@gamma-${tag}.example`, "=HYPERLINK(\"http://x\")");
  await addManualSuppression(marketer, { contactId: optedOut.id, reason: "Requested opt-out" });
  await addGlobalSuppression(await org.as("owner"), { domain: `blocked-${tag}.example`, reason: "Domain opted out" });
  const filter = { field: "industry", op: "eq", value: industry } as const;
  return { tag, industry, filter, ok, optedOut, noEmail, globalBlocked, evil };
}

describe("company export", () => {
  it("exports the matching set without personal data, and audits it", async () => {
    const f = await fixture();
    const owner = await org.as("owner");
    const csv = await exportCompanies(owner, f.filter);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toContain("Company");
    expect(lines).toHaveLength(4); // header + 3 accounts
    expect(csv).not.toMatch(/@/);
    const log = await withTenant(owner.organizationId, (tx) => tx.select({ d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "export.search_companies")));
    expect(log.some((l) => (l.d as { rows: number }).rows === 3)).toBe(true);
    expect(JSON.stringify(log)).not.toContain(f.tag); // the filter is recorded as a hash, not its content
  });

  it("needs the export permission", async () => {
    const f = await fixture();
    await expectCode(exportCompanies(await org.as("marketer"), f.filter), "FORBIDDEN");
    await expectCode(exportCompanies(await org.as("auditor"), f.filter), "FORBIDDEN");
  });

  it("never includes another organization's accounts", async () => {
    await fixture();
    const other = await otherOrganization();
    expect((await exportCompanies(other, undefined)).trim().split("\r\n")).toHaveLength(1);
  });
});

describe("people export", () => {
  it("omits suppressed people and people without a business email, and neutralises formulas", async () => {
    const f = await fixture();
    const owner = await org.as("owner");
    const csv = await exportPeople(owner, { filter: { field: "accountIndustry", op: "eq", value: f.industry }, reason });
    expect(csv).toContain(`ok@alpha-${f.tag}.example`);
    expect(csv).not.toContain(`out@alpha-${f.tag}.example`); // workspace suppression
    expect(csv).not.toContain(`blocked-${f.tag}.example`); // global domain suppression
    expect(csv).not.toContain("Noemail");
    expect(csv).toContain(`"'=HYPERLINK`);
    const log = await withTenant(owner.organizationId, (tx) => tx.select({ r: auditLogs.reason, d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "export.search_people")));
    expect(log.some((l) => l.r === reason)).toBe(true);
    expect(JSON.stringify(log)).not.toMatch(/@/);
  });

  it("needs both export and personal-data permissions and a reason", async () => {
    const f = await fixture();
    await expectCode(exportPeople(await org.as("marketer"), { filter: f.filter, reason }), "FORBIDDEN"); // can read PII, cannot export
    await expectCode(exportPeople(await org.as("analyst"), { filter: f.filter, reason }), "FORBIDDEN"); // can export, cannot read PII
    const { peopleExportInput } = await import("@/modules/search/service");
    expect(peopleExportInput.safeParse({ filter: f.filter }).success).toBe(false);
  });

  it("is isolated per organization", async () => {
    await fixture();
    const other = await otherOrganization();
    expect((await exportPeople(other, { reason })).trim().split("\r\n")).toHaveLength(1);
  });
});

describe("facets", () => {
  it("counts the filtered set and matches the search total", async () => {
    const f = await fixture();
    const marketer = await org.as("marketer");
    const facets = await companyFacets(marketer, f.filter);
    expect(facets.find((x) => x.key === "country")!.values).toEqual([{ value: "IN", count: 2 }, { value: "AE", count: 1 }]);
    expect(facets.find((x) => x.key === "industry")!.values).toEqual([{ value: f.industry, count: 1 + 2 }]);
    expect((await searchCompanies(marketer, { filter: f.filter, limit: 25 })).total).toBe(3);
    // Narrowing by a facet value gives exactly that count.
    const narrowed = await searchCompanies(marketer, { filter: { op: "and", children: [f.filter, { field: "country", op: "eq", value: "IN" }] }, limit: 25 });
    expect(narrowed.total).toBe(2);
  });

  it("covers people and stays within the organization", async () => {
    const f = await fixture();
    const marketer = await org.as("marketer");
    const facets = await peopleFacets(marketer, { field: "accountIndustry", op: "eq", value: f.industry });
    expect(facets.map((x) => x.key)).toEqual(["seniority", "department", "country", "verification"]);
    expect(facets.find((x) => x.key === "verification")!.values.reduce((n, v) => n + v.count, 0)).toBeGreaterThanOrEqual(4);
    const other = await otherOrganization();
    expect((await companyFacets(other, f.filter)).every((x) => x.values.length === 0)).toBe(true);
  });
});
