import Link from "next/link";
import { Badge, Card, Empty, human, PageHeader } from "@/components/ui";
import { stageEnum } from "@/db/schema";
import { load, pageSession } from "@/lib/page";
import { listOpportunities } from "@/modules/sales/service";

export const metadata = { title: "Sales Pipeline" };

export default async function Pipeline() {
  const { ctx } = await pageSession();
  const rows = await load(listOpportunities(ctx));
  const stages = stageEnum.enumValues.filter((s) => s !== "new" || rows.some((r) => r.opportunity.stage === s));
  return (
    <>
      <PageHeader title="Sales pipeline" description="Qualified interest handed to sales. Values are only what a salesperson enters." />
      {!rows.length ? <Empty>Positive replies create opportunities here.</Empty> : (
        <div className="flex gap-3 overflow-x-auto pb-2" tabIndex={0} role="region" aria-label="Pipeline board">
          {stages.map((stage) => {
            const items = rows.filter((r) => r.opportunity.stage === stage);
            return (
              <Card key={stage} title={`${stage === "mql" || stage === "sql" ? stage.toUpperCase() : human(stage)} (${items.length})`} className="w-64 shrink-0">
                <ul className="space-y-2">{items.map((r) => (
                  <li key={r.opportunity.id} className="rounded-md border border-slate-200 p-2 text-sm">
                    <Link className="link" href={`/app/sales/opportunities/${r.opportunity.id}`}>{r.accountName}</Link>
                    <p className="text-xs text-slate-600">{r.serviceName} · {r.contactName ?? "No contact"}</p>
                    <p className="mt-1 flex flex-wrap gap-1"><Badge>{r.owner ?? "Unassigned"}</Badge>{r.opportunity.estimatedValue !== null && <Badge tone="info">{r.opportunity.currency} {r.opportunity.estimatedValue.toLocaleString("en-IN")}</Badge>}</p>
                  </li>
                ))}</ul>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
