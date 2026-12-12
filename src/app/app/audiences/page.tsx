import Link from "next/link";
import { ApiForm } from "@/components/client";
import { Badge, Card, dateTime, Empty, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listAudiences } from "@/modules/audiences/service";
import { can } from "@/modules/governance/permissions";
import { listTopics } from "@/modules/intent/service";

export const metadata = { title: "Audiences" };

export default async function AudiencesPage() {
  const { ctx } = await pageSession();
  const audiences = await load(listAudiences(ctx));
  const topics = await load(listTopics(ctx));
  const write = can(ctx.role, "audience:write");
  return (
    <>
      <PageHeader title="Audiences" description="Reusable account lists. Static lists hold hand-picked accounts; dynamic lists re-evaluate their criteria on refresh.">
        {write && (
          <ApiForm primary trigger="New dynamic audience" endpoint="audiences" redirectTo="/app/audiences/{id}" extra={{ kind: "dynamic" }} fields={[
            { name: "name", label: "Name", required: true },
            { name: "description", label: "Description" },
            { name: "criteria.industry", label: "Industry" },
          ]} />
        )}
      </PageHeader>
      <Card>
        {audiences.length ? (
          <Table caption="Audiences" head={["Name", "Type", "Accounts", "Version", "Last refreshed"]} rows={audiences.map((a) => [
            <Link key="n" className="link" href={`/app/audiences/${a.id}`}>{a.name}</Link>,
            <Badge key="k" tone={a.kind === "dynamic" ? "info" : "neutral"}>{a.kind}</Badge>, a.memberCount, `v${a.version}`, a.lastRefreshedAt ? dateTime(a.lastRefreshedAt) : "—",
          ])} />
        ) : <Empty title="No audiences yet">{write ? "Create one here, or add accounts to a static audience from the API." : "Ask a marketer or sales manager to create one."}</Empty>}
      </Card>
      {topics.length > 0 && <p className="mt-3 text-xs text-slate-600">{topics.length} intent topic(s) available as dynamic criteria via the API (<code>criteria.intentTopicId</code>).</p>}
    </>
  );
}
