import Link from "next/link";
import { country } from "@/components/domain";
import { FilterBuilder } from "@/components/filter-builder";
import { SavedViews } from "@/components/saved-views";
import { Badge, Card, Freshness, human, PageHeader, percent, Score, Status, Table } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listAudiences } from "@/modules/audiences/service";
import { listTopics } from "@/modules/intent/service";
import { decodeFilter, encodeFilter, fieldCatalogue } from "@/modules/search/filter";
import { companyFacets, peopleFacets, searchCompanies, searchPeople } from "@/modules/search/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Advanced search" };

export default async function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const scope = p.scope === "people" ? "people" : "companies";
  const filter = await load(Promise.resolve().then(() => decodeFilter(p.f)));
  const fields = fieldCatalogue(scope === "people" ? "contacts" : "accounts").filter((f) => !f.needsPii || can(ctx.role, "contact:read_pii"));
  const [topics, audiences] = await Promise.all([load(listTopics(ctx)), load(listAudiences(ctx))]);
  const page = Math.max(1, Number(p.page) || 1);
  const result = scope === "companies" ? await load(searchCompanies(ctx, { filter, text: p.q, cursor: p.cursor, limit: 25 })) : null;
  const people = scope === "people" ? await load(searchPeople(ctx, { filter, page, limit: 25 })) : null;
  const facets = await load(scope === "people" ? peopleFacets(ctx, filter) : companyFacets(ctx, filter));
  const narrow = (field: string, value: string) => encodeFilter({ op: "and", children: [...(filter ? [filter] : []), { field, op: "eq", value }] });
  const canExport = can(ctx.role, "export:create");
  const canExportPeople = canExport && can(ctx.role, "contact:read_pii");
  const keep = { scope, ...(p.f ? { f: p.f } : {}), ...(scope === "companies" && p.q ? { q: p.q } : {}) };
  const total = result?.total ?? people?.total;
  return (
    <>
      <PageHeader title="Advanced search" description="Combine conditions with all-of / any-of groups, negation, signals, intent and audience membership. Results always respect your role's access to personal data." />
      <nav aria-label="Search type" className="mb-3 flex gap-2">
        <Link className={`btn btn-sm ${scope === "companies" ? "btn-primary" : ""}`} href="/app/search?scope=companies">Companies</Link>
        <Link className={`btn btn-sm ${scope === "people" ? "btn-primary" : ""}`} href="/app/search?scope=people">People</Link>
      </nav>
      {scope === "companies" && (
        <form method="get" action="/app/search" role="search" className="mb-3 flex items-end gap-2">
          <input type="hidden" name="scope" value="companies" />
          {p.f && <input type="hidden" name="f" value={p.f} />}
          <label className="text-sm font-medium">Search by name, domain, industry or technology<input className="input mt-1 w-80" type="search" name="q" defaultValue={p.q ?? ""} maxLength={100} /></label>
          <button className="btn btn-sm">Search</button>
          {p.q && <Link className="btn btn-sm" href={`/app/search?${new URLSearchParams(p.f ? { scope, f: p.f } : { scope })}`}>Clear text</Link>}
        </form>
      )}
      <FilterBuilder key={`${scope}:${p.f ?? ""}`} scope={scope} fields={fields} topics={topics.map((t) => [t.id, t.name])} audiences={audiences.map((a) => [a.id, a.name])} initial={filter} />
      <SavedViews ctx={ctx} page={scope === "people" ? "search_people" : "search_companies"} path="/app/search" params={keep} />
      {facets.some((f) => f.values.length > 0) && (
        <Card title="Narrow by">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {facets.filter((f) => f.values.length > 0).map((f) => (
              <div key={f.key}>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">{f.label}</h3>
                <ul className="mt-1 space-y-0.5 text-sm">
                  {f.values.map((v) => <li key={v.value}><Link className="link" href={`/app/search?${new URLSearchParams({ scope, f: narrow(f.key, v.value) })}`}>{human(v.value)}</Link> <span className="text-slate-600">({v.count})</span></li>)}
                </ul>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title={total !== null && total !== undefined ? `${total} match${total === 1 ? "" : "es"}` : undefined} actions={scope === "companies" && canExport ? (
        <a className="btn btn-sm" href={`/api/v1/search/companies/export${p.f ? `?f=${p.f}` : ""}`}>Export CSV (up to 5,000)</a>
      ) : scope === "people" && canExportPeople ? (
        <form method="get" action="/api/v1/search/people/export" className="flex items-end gap-2">
          {p.f && <input type="hidden" name="f" value={p.f} />}
          <label className="text-xs font-medium">Reason for exporting personal data<input className="input mt-0.5" name="reason" required minLength={3} maxLength={300} /></label>
          <button className="btn btn-sm">Export CSV</button>
        </form>
      ) : undefined}>
        {result && (
          <>
            <Table caption="Company results" empty="No companies match these conditions." head={["Company", "Industry", "Country", "Employees", "Score", "Signals", "Status"]} rows={result.rows.map((a) => [
              <span key="n"><Link className="link" href={`/app/accounts/${a.id}`}>{a.name}</Link><span className="block text-xs text-slate-600">{a.domain ?? "No domain"}</span></span>,
              a.industry ?? "Unknown", country(a.countryCode), a.employeeBand ?? "Unknown", <Score key="s" score={a.score} label={a.scoreLabel} />, a.signalCount, <Status key="st" value={a.status} />,
            ])} />
            {result.nextCursor && <nav aria-label="Pagination" className="mt-3 flex justify-end"><Link className="btn btn-sm" href={`/app/search?${new URLSearchParams({ ...keep, cursor: result.nextCursor })}`}>Next page</Link></nav>}
          </>
        )}
        {people && (
          <>
            <Table caption="People results" empty="No people match these conditions." head={["Name", "Role", "Account", "Market", "Verification", "Confidence", "Checked", "Suppression"]} rows={people.rows.map((c) => [
              <Link key="l" className="link" href={`/app/contacts/${c.id}`}>{c.name}</Link>, c.jobTitle ?? "Unknown", c.accountId ? <Link key="a" className="link" href={`/app/accounts/${c.accountId}`}>{c.accountName}</Link> : "—",
              country(c.countryCode), <Status key="v" value={c.verification} />, percent(c.confidence), <Freshness key="f" at={c.lastVerifiedAt} />, c.suppressed ? <Badge key="s" tone="bad">Suppressed</Badge> : "Not suppressed",
            ])} />
            <nav aria-label="Pagination" className="mt-3 flex justify-end gap-2">
              {page > 1 && <Link className="btn btn-sm" href={`/app/search?${new URLSearchParams({ ...keep, page: String(page - 1) })}`}>Previous</Link>}
              {people.hasMore && <Link className="btn btn-sm" href={`/app/search?${new URLSearchParams({ ...keep, page: String(page + 1) })}`}>Next page</Link>}
            </nav>
          </>
        )}
      </Card>
    </>
  );
}
