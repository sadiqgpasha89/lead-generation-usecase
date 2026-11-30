import Link from "next/link";
import { ActionButton } from "@/components/client";
import { NewIcp, country } from "@/components/domain";
import { Card, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";
import { listIcps } from "@/modules/icp/service";

export const metadata = { title: "ICP Builder" };

export default async function Icps() {
  const { ctx } = await pageSession();
  const rows = await load(listIcps(ctx));
  const services = await load(listServices(ctx));
  return (
    <>
      <PageHeader title="ICP Builder" description="Versioned ideal customer profiles, one per service line. Campaigns keep the version they were built with.">
        {can(ctx.role, "agent:run") && <ActionButton label="Recalculate scores" endpoint="scores/recalculate" success="Scores updated." />}
        {can(ctx.role, "icp:write") && <NewIcp services={services.map((s) => [s.id, s.name])} />}
      </PageHeader>
      <Card>
        <Table caption="ICP profiles" empty="Create a profile to start scoring accounts." head={["Profile", "Service", "Markets", "Industries", "Version", "Status"]} rows={rows.map((r) => [
          <Link key="l" className="link" href={`/app/icp/${r.profile.id}`}>{r.profile.name}</Link>, r.serviceName, r.version.markets.map(country).join(", ") || "—", r.version.industries.join(", ") || "—", `v${r.profile.currentVersion}`, <Status key="s" value={r.profile.status} />,
        ])} />
      </Card>
    </>
  );
}
