import Link from "next/link";
import { Card, date, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listCampaigns } from "@/modules/campaigns/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Campaigns" };

export default async function Campaigns() {
  const { ctx } = await pageSession();
  const rows = await load(listCampaigns(ctx));
  return (
    <>
      <PageHeader title="Campaigns" description="Nothing is sent without an approval bound to the exact content, audience, sender and schedule.">
        {can(ctx.role, "campaign:write") && <Link className="btn btn-primary" href="/app/campaigns/new">New campaign</Link>}
      </PageHeader>
      <Card>
        <Table caption="Campaigns" empty="Create a campaign from an approved service, an active ICP and approved content." head={["Campaign", "Service", "Status", "Sent", "Replies", "Owner", "Created"]} rows={rows.map((r) => [
          <Link key="l" className="link" href={`/app/campaigns/${r.campaign.id}`}>{r.campaign.name}</Link>, r.serviceName, <Status key="s" value={r.campaign.status} />, r.sent, r.replies, r.owner ?? "—", date(r.campaign.createdAt),
        ])} />
      </Card>
    </>
  );
}
