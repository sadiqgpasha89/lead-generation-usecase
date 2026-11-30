import { ActionButton } from "@/components/client";
import { Badge, Card, dateTime, human, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listIntegrations } from "@/modules/admin/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Integrations" };

export default async function Integrations() {
  const { ctx } = await pageSession();
  const d = await load(listIntegrations(ctx));
  return (
    <>
      <PageHeader title="Integrations" description="Credentials are configured as server environment variables and are never shown here." />
      <p className="mb-4"><Badge tone={d.simulatedOnly ? "good" : "warn"}>{d.simulatedOnly ? "Email is simulated: nothing leaves this system" : d.outboundAllowed ? "Real outbound enabled" : "Real outbound blocked"}</Badge></p>
      <Card>
        <Table caption="Integrations" head={["Integration", "Category", "State", "Mode", "Details", "Last check", ""]} rows={d.items.map((i) => [
          i.displayName, human(i.category), <Status key="s" value={i.status} />, <Badge key="m" tone={i.mode === "live" ? "good" : i.mode === "simulated" ? "info" : "neutral"}>{human(i.mode)}</Badge>, i.detail, dateTime(i.lastTestedAt),
          can(ctx.role, "integration:manage") && i.status === "connected" ? <ActionButton key="t" small label="Check" endpoint={`integrations/${i.provider}/test`} success="Passed." /> : "",
        ])} />
      </Card>
    </>
  );
}
