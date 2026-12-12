import Link from "next/link";
import { country } from "@/components/domain";
import { FilterBuilder } from "@/components/filter-builder";
import { SavedViews } from "@/components/saved-views";
import { Badge, Card, Freshness, PageHeader, percent, Score, Status, Table } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listAudiences } from "@/modules/audiences/service";
import { listTopics } from "@/modules/intent/service";
import { decodeFilter, fieldCatalogue } from "@/modules/search/filter";
import { searchCompanies, searchPeople } from "@/modules/search/service";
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
  const result = scope === "companies" ? await load(searchCompanies(ctx, { filter, cursor: p.cursor, limit: 25 })) : null;
  const people = scope === "people" ? await load(searchPeople(ctx, { filter, page, limit: 25 })) : null;
  const keep = { scope, ...(p.f ? { f: p.f } : {}) };
  const total = result?.total ?? people?.total;
  return (
    <>
      <PageHeader title="Advanced search" description="Combine conditions with all-of / any-of groups, negation, signals, intent and audience membership. Results always respect your role's access to personal data." />
      <nav aria-label="Search type" className="mb-3 flex gap-2">
        <Link className={`btn btn-sm ${scope === "companies" ? "btn-primary" : ""}`} href="/app/search?scope=companies">Companies</Link>
        <Link className={`btn btn-sm ${scope === "people" ? "btn-primary" : ""}`} href="/app/search?scope=people">People</Link>
      </nav>
      <FilterBuilder key={`${scope}:${p.f ?? ""}`} scope={scope} fields={fields} topics={topics.map((t) => [t.id, t.name])} audiences={audiences.map((a) => [a.id, a.name])} initial={filter} />
      <SavedViews ctx={ctx} page={scope === "people" ? "search_people" : "search_companies"} path="/app/search" params={keep} />
      <Card title={total !== null && total !== undefined ? `${total} match${total === 1 ? "" : "es"}` : undefined}>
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
