import Link from "next/link";
import { Badge, Bars, Card, dateTime, Empty, Filters, human, Metric, PageHeader, Select, Status, TextFilter } from "@/components/ui";
import { country } from "@/components/domain";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listRuns } from "@/modules/agents/runtime";
import { analytics, analyticsQuery, METRICS } from "@/modules/analytics/service";
import { listApprovals } from "@/modules/campaigns/service";
import { can } from "@/modules/governance/permissions";
import { listAlerts } from "@/modules/operations/service";
import { listSignals } from "@/modules/signals/service";

export const metadata = { title: "Overview" };

export default async function Overview({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const params = await flatParams(searchParams);
  const query = analyticsQuery.safeParse(params).data ?? {};
  const data = await load(analytics(ctx, query));
  const { rows: signals } = await load(listSignals(ctx, { page: 1 }));
  const approvals = (await load(listApprovals(ctx))).filter((a) => a.approval.status === "pending");
  const runs = can(ctx.role, "agent:read") ? await load(listRuns(ctx)) : [];
  const openAlerts = (await load(listAlerts(ctx, "open")));
  const v = data.values;
  return (
    <>
      <PageHeader title="Overview" description={`Refreshed ${dateTime(data.generatedAt)} (IST). Figures reflect records in this workspace only.`} />
      {openAlerts.length > 0 && (
        <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950">
          <span><strong>{openAlerts.length} open operational alert(s)</strong>: {openAlerts[0]!.title}</span>
          <Link className="link font-medium" href="/app/operations">Inspect alerts & recovery</Link>
        </div>
      )}
      <Filters action="/app/overview">
        <TextFilter name="from" label="From" type="date" value={params.from} />
        <TextFilter name="to" label="To" type="date" value={params.to} />
        <Select name="service" label="Service line" value={params.service} options={data.options.services.map((s) => [s.id, s.name])} />
        <Select name="campaign" label="Campaign" value={params.campaign} options={data.options.campaigns.map((c) => [c.id, c.name])} />
        <Select name="country" label="Market" value={params.country} options={data.options.countries.map((c) => [c, country(c)])} />
        <Select name="owner" label="Owner" value={params.owner} options={data.options.owners.map((o) => [o.id, o.name ?? "Unknown"])} />
      </Filters>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Discovered accounts" value={v.discovered} href="/app/accounts" />
        <Metric label="ICP-qualified" value={v.qualified} hint="Score 60 or higher" href="/app/leads" />
        <Metric label="Usable contacts" value={v.contacts} href="/app/contacts" />
        <Metric label="Active campaigns" value={data.activeCampaigns} href="/app/campaigns" />
        <Metric label="Positive replies" value={v.positive} href="/app/outreach" />
        <Metric label="Meetings" value={v.meetings} href="/app/meetings" />
        <Metric label="Pipeline" value={data.pipeline ? Object.entries(data.pipeline).map(([c, n]) => `${c} ${n.toLocaleString("en-IN")}`).join(", ") : "Unavailable"} hint={data.pipeline ? "Human-entered values only" : "No opportunity values entered"} href="/app/sales/pipeline" />
        <Metric label="AI spend" value={`$${data.cost.aiSpendUsd.toFixed(2)}`} hint={data.cost.aiSpendUsd === 0 ? "Offline mock model" : "Estimated from token usage"} href="/app/agents" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Funnel"><Bars caption="Funnel" items={[["Discovered accounts", v.discovered], ["Qualified accounts", v.qualified], ["Usable contacts", v.contacts], ["Messages delivered", v.delivered], ["Positive replies", v.positive], ["Opportunities", v.opportunities], ["Meetings", v.meetings]]} /></Card>
        <Card title="Pending approvals" actions={<Link className="link text-sm" href="/app/approvals">Open queue</Link>}>
          {approvals.length ? <ul className="space-y-2 text-sm">{approvals.map((a) => <li key={a.approval.id} className="flex justify-between gap-2"><Link className="link" href={`/app/campaigns/${a.campaignId}`}>{a.campaignName}</Link><Badge tone="warn">{a.approval.riskSummary.audienceSize} recipients</Badge></li>)}</ul> : <Empty title="Nothing awaiting approval" />}
        </Card>
        <Card title="Recent signals" actions={<Link className="link text-sm" href="/app/signals">All signals</Link>}>
          {signals.length ? <ul className="space-y-2 text-sm">{signals.slice(0, 6).map((s) => <li key={s.signal.id} className="flex justify-between gap-2"><Link className="link" href={`/app/signals/${s.signal.id}`}>{s.accountName}: {human(s.signal.signalType)}</Link><Status value={s.signal.status} /></li>)}</ul> : <Empty />}
        </Card>
        <Card title="Agent health">
          {runs.length ? <p className="text-sm">{runs.filter((r) => r.run.status === "succeeded").length} succeeded, {runs.filter((r) => r.run.status === "running" || r.run.status === "queued").length} in progress, <strong>{runs.filter((r) => r.run.status === "failed").length} failed</strong> (latest {runs.length} runs). <Link className="link" href="/app/agents">View runs</Link></p> : <Empty />}
        </Card>
      </div>
      <details className="card mt-4"><summary className="cursor-pointer text-sm font-semibold">Metric definitions</summary><dl className="mt-2 space-y-1 text-sm">{Object.entries(METRICS).map(([k, text]) => <div key={k}><dt className="inline font-medium">{human(k)}: </dt><dd className="inline text-slate-700">{text}</dd></div>)}</dl></details>
    </>
  );
}
