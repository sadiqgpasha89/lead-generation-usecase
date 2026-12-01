import Link from "next/link";
import { ActionButton } from "@/components/client";
import { country } from "@/components/domain";
import { Badge, Bars, Card, Filters, human, Metric, PageHeader, percent, Select, Status, Table, TextFilter, dateTime } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { getAttributionReport, listAgentEvaluations, type AttributionModel } from "@/modules/analytics/attribution";
import { analytics, analyticsQuery, METRICS } from "@/modules/analytics/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Analytics" };

export default async function Analytics({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const model = (["first_touch", "last_touch", "linear"].includes(p.model ?? "") ? p.model : "linear") as AttributionModel;
  const d = await load(analytics(ctx, analyticsQuery.safeParse(p).data ?? {}));
  const attr = await load(getAttributionReport(ctx, model));
  const evals = can(ctx.role, "agent:read") ? await load(listAgentEvaluations(ctx)) : [];
  const q = d.quality;
  const rate = (n: number, of: number) => (of ? `${percent(n / of)} (${n}/${of})` : "No data yet");
  return (
    <>
      <PageHeader title="Analytics & Attribution" description={`Period ${p.from ?? "all time"} to ${p.to ?? "now"} (dates in UTC). Generated ${dateTime(d.generatedAt)} IST. Observed values and model-derived attribution are separated explicitly.`}>
        {can(ctx.role, "analytics:read") && <ActionButton label="Sync attribution touches" endpoint="analytics/attribution/sync" success="Touches synced." />}
        {can(ctx.role, "agent:run") && <ActionButton label="Run agent evals" endpoint="agents/evaluations/run" success="Evaluations completed." />}
        {can(ctx.role, "export:create") && <a className="btn" href={`/api/v1/analytics/export?${new URLSearchParams(p)}`}>Export CSV</a>}
      </PageHeader>
      <Filters action="/app/analytics">
        <TextFilter name="from" label="From" type="date" value={p.from} />
        <TextFilter name="to" label="To" type="date" value={p.to} />
        <Select name="model" label="Attribution model" value={model} options={[["linear", "Linear multi-touch"], ["first_touch", "First-touch"], ["last_touch", "Last-touch"]]} />
        <Select name="service" label="Service" value={p.service} options={d.options.services.map((s) => [s.id, s.name])} />
        <Select name="campaign" label="Campaign" value={p.campaign} options={d.options.campaigns.map((c) => [c.id, c.name])} />
        <Select name="country" label="Region" value={p.country} options={d.options.countries.map((c) => [c, country(c)])} />
        <Select name="industry" label="Industry" value={p.industry} options={d.options.industries.map((i) => [i, i])} />
        <Select name="owner" label="Owner" value={p.owner} options={d.options.owners.map((o) => [o.id, o.name ?? "Unknown"])} />
      </Filters>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Positive reply rate" value={q.sent ? percent(d.values.positive / q.sent) : "—"} hint={`${d.values.positive} positive of ${q.sent} sent`} />
        <Metric label="Bounce rate" value={q.sent ? percent(q.bounced / q.sent) : "—"} hint={rate(q.bounced, q.sent)} />
        <Metric label="Opt-out and complaint rate" value={q.sent ? percent(q.optOuts / q.sent) : "—"} hint={rate(q.optOuts, q.sent)} />
        <Metric label="Signal acceptance" value={percent(q.signalAcceptance)} hint="Accepted / reviewed" />
        <Metric label="Verified contact share" value={percent(q.verifiedShare)} hint="Verified / all contacts" />
        <Metric label="AI spend" value={`$${d.cost.aiSpendUsd.toFixed(2)}`} hint={`${d.cost.runs} runs, ${d.cost.failedRuns} failed`} />
        <Metric label="AI cost per researched account" value={d.cost.perResearchedAccount === null ? "Unavailable" : `$${d.cost.perResearchedAccount.toFixed(4)}`} hint="Needs measured spend" />
        <Metric label="Cost per lead / ROI" value="Unavailable" hint="Campaign, provider and revenue inputs are not captured" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Funnel"><Bars caption="Funnel" items={Object.entries(d.values)} /></Card>
        <Card title="Funnel Conversion Rates (Observed)">
          <Table caption="Conversion rates" head={["Stage transition", "Rate", "Denominator"]} rows={[
            ["Discovered → Qualified (Score 60+)", percent(d.conversion.discoveredToQualified), `${d.values.discovered} discovered`],
            ["Qualified → Opportunity", percent(d.conversion.qualifiedToOpportunity), `${d.values.qualified} qualified`],
            ["Opportunity → SQL+", percent(d.conversion.opportunityToSql), `${d.values.opportunities} opportunities`],
            ["Opportunity → Won", percent(d.conversion.opportunityToWin), `${d.values.opportunities} opportunities`],
          ]} />
        </Card>
        <Card title={`Channel Attribution (${human(model)})`} actions={<Badge tone="info">Coverage: {percent(attr.coverage.attributionCoverage)}</Badge>}>
          <Table caption="Channel attribution" head={["Channel", "Observed Touches", "Attributed Opps (Model)", "Attributed Value (Model)"]} rows={attr.channels.map((c) => [
            human(c.channel), c.touchCount, c.attributedOpportunities, c.attributedValue ? c.attributedValue.toLocaleString("en-IN") : "—",
          ])} />
          <ul className="mt-2 list-disc pl-4 text-xs text-slate-600">{attr.coverage.disclosures.map((note) => <li key={note}>{note}</li>)}</ul>
        </Card>
        <Card title="Qualified accounts by industry"><Bars caption="By industry" items={d.byIndustry} /></Card>
        <Card title="Accounts by market"><Bars caption="By market" items={d.byCountry.map(([c, n]) => [country(c), n])} /></Card>
        <Card title="By campaign"><Table caption="Campaign performance" head={["Campaign", "Delivered", "Positive", "Opportunities"]} rows={d.byCampaign.map((c) => [c.name, c.delivered, c.positive, c.opportunities])} /></Card>
        <Card title="A/B Experiments & Statistical Caution">
          <Table caption="Experiments" head={["Experiment", "KPI", "Status", "Winner"]} rows={d.experiments.map((e) => [e.name, human(e.primaryKpi), <Status key="s" value={e.status} />, e.winnerVariant ?? "Pending"])} />
          <p className="mt-2 text-xs text-slate-600">Review sample sizes before declaring statistical significance.</p>
        </Card>
        {can(ctx.role, "agent:read") && (
          <Card title="Agent Evaluation Quality" actions={<Link className="link text-xs" href="/app/agents">Agent runs</Link>}>
            <Table caption="Agent evaluations" head={["Agent", "Prompt", "Pass", "Groundedness", "Schema Validity"]} rows={evals.slice(0, 10).map((ev) => [
              ev.agentId, ev.promptVersion, `${ev.passCount}/${ev.sampleCount}`, percent(ev.groundednessScore), percent(ev.schemaValidityRate),
            ])} />
          </Card>
        )}
        <Card title="Definitions" className="lg:col-span-2"><dl className="space-y-1 text-sm">{Object.entries(METRICS).map(([k, t]) => <div key={k}><dt className="inline font-medium">{human(k)}: </dt><dd className="inline">{t}</dd></div>)}</dl></Card>
      </div>
    </>
  );
}
