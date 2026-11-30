import Link from "next/link";
import { ApiForm, AutoRefresh } from "@/components/client";
import { Card, date, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listRuns } from "@/modules/agents/runtime";
import { listServices } from "@/modules/catalogue/service";
import { listContent } from "@/modules/content/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Content Studio" };

export default async function Content() {
  const { ctx } = await pageSession();
  const rows = await load(listContent(ctx));
  const services = (await load(listServices(ctx))).filter((s) => s.status === "active");
  const busy = can(ctx.role, "agent:read") && (await load(listRuns(ctx))).some((r) => r.run.workflowName === "generateContent" && ["queued", "running"].includes(r.run.status));
  return (
    <>
      <PageHeader title="Content Studio" description="Drafts use approved claims only, are checked by deterministic QA, and stay drafts until a reviewer approves them.">
        {can(ctx.role, "content:write") && <ApiForm primary trigger="Generate draft" submit="Generate" endpoint="content/generate" success="Generation started. The draft appears here shortly." fields={[
          { name: "title", label: "Title", required: true }, { name: "serviceOfferingId", label: "Service (approved only)", type: "select", required: true, options: services.map((s) => [s.id, s.name]) },
          { name: "persona", label: "Persona", required: true, value: "Data and technology leader" }, { name: "tone", label: "Tone", type: "select", options: [["consultative", "Consultative"], ["professional", "Professional"], ["direct", "Direct"]], value: "consultative" },
          { name: "step", label: "Sequence step", type: "number", value: 1 }, { name: "cta", label: "Call to action", required: true, value: "Would a 20 minute conversation be useful?" },
        ]} />}
      </PageHeader>
      <AutoRefresh active={busy} />
      <Card>
        <Table caption="Content" empty="No drafts yet." head={["Title", "Service", "Persona", "Version", "QA", "Status", "Updated"]} rows={rows.map((r) => [
          <Link key="l" className="link" href={`/app/content/${r.asset.id}`}>{r.asset.title}</Link>, r.serviceName, r.asset.persona ?? "—", `v${r.asset.currentVersion}`, <Status key="q" value={r.revision.qaResult.verdict} />, <Status key="s" value={r.asset.status} />, date(r.asset.updatedAt),
        ])} />
      </Card>
    </>
  );
}
