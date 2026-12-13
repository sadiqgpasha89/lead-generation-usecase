import Link from "next/link";
import { Badge, Card, dateTime, Empty, human, PageHeader, Status, Table } from "@/components/ui";
import { stageEnum } from "@/db/schema";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listOpportunities } from "@/modules/sales/service";

export const metadata = { title: "Sales Pipeline" };

export default async function Pipeline({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const view = p.view === "table" ? "table" : "kanban";
  const rows = await load(listOpportunities(ctx));
  const stages = stageEnum.enumValues.filter((s) => s !== "new" || rows.some((r) => r.opportunity.stage === s));
  return (
    <>
      <PageHeader title="Sales pipeline" description="Qualified interest handed to sales. Values are only what a salesperson enters.">
        <Link className={`btn btn-sm ${view === "kanban" ? "btn-primary" : ""}`} href="/app/sales/pipeline?view=kanban">Kanban</Link>
        <Link className={`btn btn-sm ${view === "table" ? "btn-primary" : ""}`} href="/app/sales/pipeline?view=table">Table</Link>
      </PageHeader>
      {!rows.length ? <Empty>Positive replies create opportunities here.</Empty> : view === "table" ? (
        <Card>
          <Table
            caption="Pipeline table"
            head={["Opportunity", "Account", "Service", "Stage", "Owner", "Value", "CRM", "Updated"]}
            rows={rows.map((r) => [
              <Link key="o" className="link font-medium" href={`/app/sales/opportunities/${r.opportunity.id}`}>{r.opportunity.name}</Link>,
              r.accountName,
              r.serviceName ?? "—",
              <Status key="s" value={r.opportunity.stage} />,
              r.owner ?? "Unassigned",
              r.opportunity.estimatedValue !== null ? `${r.opportunity.currency} ${r.opportunity.estimatedValue.toLocaleString("en-IN")}` : "—",
              r.opportunity.externalCrmId ?? "Not synced",
              dateTime(r.opportunity.updatedAt),
            ])}
          />
        </Card>
      ) : (
        <div className="flex min-h-[60vh] gap-3 overflow-x-auto pb-3" tabIndex={0} role="region" aria-label="Pipeline board">
          {stages.map((stage) => {
            const items = rows.filter((r) => r.opportunity.stage === stage);
            return (
              <section key={stage} aria-label={`${human(stage)} stage`} className="flex w-60 shrink-0 flex-col rounded-xl border border-slate-200 bg-slate-100/70 p-3">
                <h2 className="mb-3 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider text-slate-600"><span>{stage === "mql" || stage === "sql" ? stage.toUpperCase() : human(stage)}</span><span className="rounded-full bg-white px-2 py-0.5 text-slate-700 ring-1 ring-slate-200 tabular-nums">{items.length}</span></h2>
                {!items.length && <p className="rounded-lg border border-dashed border-slate-300 px-3 py-6 text-center text-xs text-slate-500">No opportunities</p>}
                <ul className="space-y-2">{items.map((r) => (
                  <li key={r.opportunity.id} className="rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-card transition hover:shadow-lift">
                    <Link className="link" href={`/app/sales/opportunities/${r.opportunity.id}`}>{r.accountName}</Link>
                    <p className="text-xs text-slate-600">{r.serviceName} · {r.contactName ?? "No contact"}</p>
                    <p className="mt-1 flex flex-wrap gap-1"><Badge>{r.owner ?? "Unassigned"}</Badge>{r.opportunity.estimatedValue !== null && <Badge tone="info">{r.opportunity.currency} {r.opportunity.estimatedValue.toLocaleString("en-IN")}</Badge>}</p>
                  </li>
                ))}</ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
