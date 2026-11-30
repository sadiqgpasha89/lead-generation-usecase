import Link from "next/link";
import { SettingsNav } from "@/components/settings-nav";
import { Card, dateTime, Filters, human, PageHeader, Status, Table, TextFilter } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { auditQuery, listAudit } from "@/modules/admin/service";

export const metadata = { title: "Audit log" };

export default async function Audit({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const { rows, next } = await load(listAudit(ctx, auditQuery.safeParse(p).data ?? {}));
  return (
    <>
      <PageHeader title="Audit log" description="Append-only record of privileged, approval, outreach, suppression and consent actions." />
      <SettingsNav />
      <Filters action="/app/settings/audit"><TextFilter name="action" label="Action starts with" value={p.action} /></Filters>
      <Card>
        <Table caption="Audit entries" head={["When", "Actor", "Action", "Outcome", "Object", "Reason", "Details", "Request"]} rows={rows.map(({ entry: e, actor }) => [
          dateTime(e.createdAt), actor ?? human(e.actorType), <code key="a" className="text-xs">{e.action}</code>, <Status key="o" value={e.outcome === "success" ? "succeeded" : e.outcome} />, e.objectType ?? "—", e.reason ?? "—", <code key="d" className="block max-w-xs break-words text-xs">{e.details ? JSON.stringify(e.details) : ""}</code>, <span key="r" className="text-xs">{e.requestId ?? "—"}</span>,
        ])} />
        {next && <div className="mt-3 flex justify-end"><Link className="btn btn-sm" href={`/app/settings/audit?${new URLSearchParams({ ...p, before: next })}`}>Older entries</Link></div>}
      </Card>
    </>
  );
}
