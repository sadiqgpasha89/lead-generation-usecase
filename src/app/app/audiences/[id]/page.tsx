import Link from "next/link";
import { AskAssistant } from "@/components/ask-assistant";
import { ActionButton } from "@/components/client";
import { Badge, Card, dateTime, Facts, PageHeader, Table } from "@/components/ui";
import { flatParams, load, pageSession, requireId, type SearchParams } from "@/lib/page";
import { getAudience, memberQuery } from "@/modules/audiences/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Audience" };

export default async function AudiencePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const query = memberQuery.safeParse(await flatParams(searchParams)).data ?? memberQuery.parse({});
  const { audience, members, nextCursor } = await load(getAudience(ctx, id, query));
  const write = can(ctx.role, "audience:write");
  const criteria = Object.entries(audience.criteria).map(([k, v]) => `${k}: ${String(v)}`);
  return (
    <>
      <PageHeader title={audience.name} description={audience.description ?? undefined} crumbs={[["/app/audiences", "Audiences"]]}>
        {write && audience.kind === "dynamic" && <ActionButton variant="primary" label="Refresh now" endpoint={`audiences/${audience.id}/refresh`} />}
        {can(ctx.role, "export:create") && <a className="btn" href={`/api/v1/audiences/${audience.id}/export`}>Export CSV</a>}
      </PageHeader>
      <div className="space-y-4">
        <Card title="Definition">
          <Facts items={[
            ["Type", <Badge key="t" tone={audience.kind === "dynamic" ? "info" : "neutral"}>{audience.kind}</Badge>],
            ["Accounts", audience.memberCount], ["Version", `v${audience.version}`],
            ["Last refreshed", audience.lastRefreshedAt ? dateTime(audience.lastRefreshedAt) : "Never"],
            ["Criteria", audience.kind === "dynamic" ? criteria.join(" · ") || "None" : "Hand-picked accounts"],
          ]} />
        </Card>
        {can(ctx.role, "agent:run") && audience.memberCount >= 2 && <Card title="Ask about this audience"><AskAssistant audienceId={audience.id} /></Card>}
        <Card title="Accounts">
          <Table caption="Audience accounts" empty="No accounts in this audience." head={["Company", "Industry", "Country", "Status", "Added", ""]} rows={members.map((m) => [
            <Link key="n" className="link" href={`/app/accounts/${m.accountId}`}>{m.name}</Link>, m.industry ?? "Unknown", m.countryCode ?? "—", m.status, `${m.addedVia} · ${dateTime(m.addedAt)}`,
            write && audience.kind === "static" ? <ActionButton key="r" small label="Remove" endpoint={`audiences/${audience.id}/members/remove`} body={{ accountId: m.accountId }} /> : "",
          ])} />
          {nextCursor && <nav aria-label="Pagination" className="mt-3 flex justify-end"><Link className="btn btn-sm" href={`/app/audiences/${audience.id}?cursor=${nextCursor}`}>Next page</Link></nav>}
        </Card>
      </div>
    </>
  );
}
