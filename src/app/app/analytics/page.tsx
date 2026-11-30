import { country } from "@/components/domain";
import { Bars, Card, Filters, human, Metric, PageHeader, percent, Select, Table, TextFilter, dateTime } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { analytics, analyticsQuery, METRICS } from "@/modules/analytics/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Analytics" };

export default async function Analytics({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const d = await load(analytics(ctx, analyticsQuery.safeParse(p).data ?? {}));
  const q = d.quality;
  const rate = (n: number, of: number) => (of ? `${percent(n / of)} (${n}/${of})` : "No data yet");
  return (
    <>
      <PageHeader title="Analytics" description={`Period ${p.from ?? "all time"} to ${p.to ?? "now"} (dates in UTC). Generated ${dateTime(d.generatedAt)} IST. Attribution is by source campaign and does not imply causation.`}>
        {can(ctx.role, "export:create") && <a className="btn" href={`/api/v1/analytics/export?${new URLSearchParams(p)}`}>Export CSV</a>}
      </PageHeader>
      <Filters action="/app/analytics">
        <TextFilter name="from" label="From" type="date" value={p.from} />
        <TextFilter name="to" label="To" type="date" value={p.to} />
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
        <Card title="Qualified accounts by industry"><Bars caption="By industry" items={d.byIndustry} /></Card>
        <Card title="Accounts by market"><Bars caption="By market" items={d.byCountry.map(([c, n]) => [country(c), n])} /></Card>
        <Card title="By campaign"><Table caption="Campaign performance" head={["Campaign", "Delivered", "Positive", "Opportunities"]} rows={d.byCampaign.map((c) => [c.name, c.delivered, c.positive, c.opportunities])} /></Card>
        <Card title="Definitions" className="lg:col-span-2"><dl className="space-y-1 text-sm">{Object.entries(METRICS).map(([k, t]) => <div key={k}><dt className="inline font-medium">{human(k)}: </dt><dd className="inline">{t}</dd></div>)}</dl></Card>
      </div>
    </>
  );
}
