import Link from "next/link";
import { ApiForm, CsvImport, ActionButton } from "@/components/client";
import { country } from "@/components/domain";
import { SavedViews } from "@/components/saved-views";
import { Card, date, Filters, human, PageHeader, Score, Select, Status, Table, TextFilter } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { accountFacets, accountQuery, listAccounts, listDuplicates } from "@/modules/accounts/service";
import { accountStatusEnum } from "@/db/schema";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Accounts" };

export default async function Accounts({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const query = accountQuery.safeParse(p).data ?? accountQuery.parse({});
  const result = await load(listAccounts(ctx, query));
  const facets = await load(accountFacets(ctx));
  const duplicates = await load(listDuplicates(ctx));
  const write = can(ctx.role, "account:write");
  const { cursor: _cursor, ...filters } = p;
  return (
    <>
      <PageHeader title="Accounts" description="Companies with source provenance, deterministic scores and signals.">
        {can(ctx.role, "export:create") && <a className="btn" href={`/api/v1/accounts/export?${new URLSearchParams(filters)}`}>Export CSV</a>}
        {write && <CsvImport />}
        {write && <ApiForm trigger="Add account" primary endpoint="accounts" fields={[{ name: "legalName", label: "Company name", required: true }, { name: "domain", label: "Domain" }, { name: "countryCode", label: "Country code" }, { name: "industry", label: "Industry" }, { name: "employeeBand", label: "Employee band" }, { name: "technologies", label: "Technologies", type: "codes" }]} />}
      </PageHeader>
      <Filters action="/app/accounts">
        <TextFilter name="q" label="Company or domain" value={p.q} />
        <Select name="country" label="Country" value={p.country} options={facets.countries.map((c) => [c, country(c)])} />
        <Select name="industry" label="Industry" value={p.industry} options={facets.industries.map((i) => [i, i])} />
        <Select name="status" label="Status" value={p.status} options={accountStatusEnum.enumValues.map((s) => [s, human(s)])} />
        <Select name="minScore" label="Minimum score" value={p.minScore} options={[["40", "40+"], ["60", "60+"], ["80", "80+"]]} />
      </Filters>
      <SavedViews ctx={ctx} page="accounts" path="/app/accounts" params={p} />
      {duplicates.length > 0 && (
        <Card title={`Possible duplicates to review (${duplicates.length})`} className="mb-4">
          <Table caption="Duplicate candidates" head={["Existing", "Incoming", "Reason", "Decision"]} rows={duplicates.map((d) => [
            `${d.accountName} (${d.accountDomain ?? "no domain"})`, `${d.candidate.incoming.legalName} (${d.candidate.incoming.domain ?? "no domain"})`, d.candidate.reason,
            write ? <span key="a" className="flex gap-2"><ActionButton small label="Same company" endpoint={`duplicates/${d.candidate.id}`} body={{ decision: "same_company" }} /><ActionButton small label="Keep separate" endpoint={`duplicates/${d.candidate.id}`} body={{ decision: "keep_separate" }} /></span> : "—",
          ])} />
        </Card>
      )}
      <Card>
        <Table caption="Accounts" empty="No accounts match. Import a CSV or run discovery from an ICP." head={["Company", "Industry", "Country", "Employees", "Score", "Signals", "Researched", "Status", "Owner"]} rows={result.rows.map((a) => [
          <span key="n"><Link className="link" href={`/app/accounts/${a.id}`}>{a.name}</Link><span className="block text-xs text-slate-600">{a.domain ?? "No domain"}</span></span>,
          a.industry ?? "Unknown", country(a.countryCode), a.employeeBand ?? "Unknown", <Score key="s" score={a.score} label={a.scoreLabel} />, a.signalCount, date(a.lastResearchedAt), <Status key="st" value={a.status} />, a.ownerName ?? "Unassigned",
        ])} />
        <nav aria-label="Pagination" className="mt-3 flex justify-end gap-2">
          {p.cursor && <Link className="btn btn-sm" href={`/app/accounts?${new URLSearchParams(filters)}`}>First page</Link>}
          {result.nextCursor && <Link className="btn btn-sm" href={`/app/accounts?${new URLSearchParams({ ...filters, cursor: result.nextCursor })}`}>Next page</Link>}
        </nav>
      </Card>
    </>
  );
}
