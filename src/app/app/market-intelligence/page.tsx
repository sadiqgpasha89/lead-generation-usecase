import Link from "next/link";
import { ApiForm } from "@/components/client";
import { Bars, Card, date, dateTime, Empty, Filters, PageHeader, percent, Select, Status, Table, Freshness, human } from "@/components/ui";
import { country, NewIcp, signalOptions } from "@/components/domain";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";
import { listCompetitors, listMarketingEvents, listSeoPlans } from "@/modules/intelligence/service";
import { listSignals, signalQuery } from "@/modules/signals/service";

export const metadata = { title: "Market Intelligence" };

export default async function Market({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const services = await load(listServices(ctx));
  const competitors = await load(listCompetitors(ctx));
  const events = await load(listMarketingEvents(ctx));
  const seoPlans = await load(listSeoPlans(ctx));
  // Pilot scale: aggregate over the most recent source-backed signals.
  const all = [];
  for (let page = 1; page <= 8; page++) {
    const batch = await load(listSignals(ctx, { page, type: signalQuery.shape.type.safeParse(p.type).data }));
    all.push(...batch.rows);
    if (!batch.hasMore) break;
  }
  const rows = all.filter((r) => !["rejected", "dismissed", "expired"].includes(r.signal.status))
    .filter((r) => (!p.country || r.countryCode === p.country) && (!p.industry || r.industry === p.industry) && (!p.service || r.signal.relevantServiceIds.includes(p.service)));
  const tally = (key: (r: (typeof rows)[number]) => string) => Object.entries(rows.reduce<Record<string, number>>((m, r) => { const k = key(r); m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const uniq = (values: (string | null)[]) => [...new Set(values.filter((x): x is string => Boolean(x)))].sort();
  return (
    <>
      <PageHeader title="Market Intelligence" description="Source-backed account events. A signal is a reason to investigate, not proof of budget or purchase intent.">
        {can(ctx.role, "icp:write") && <NewIcp services={services.map((s) => [s.id, s.name])} label="Create draft ICP" />}
      </PageHeader>
      <Filters action="/app/market-intelligence">
        <Select name="country" label="Market" value={p.country} options={uniq(all.map((r) => r.countryCode)).map((c) => [c, country(c)])} />
        <Select name="industry" label="Industry" value={p.industry} options={uniq(all.map((r) => r.industry)).map((i) => [i, i])} />
        <Select name="service" label="Service" value={p.service} options={services.map((s) => [s.id, s.name])} />
        <Select name="type" label="Signal type" value={p.type} options={signalOptions} />
      </Filters>
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Card title="By signal type"><Bars caption="Signals by type" items={tally((r) => r.signal.signalType)} /></Card>
        <Card title="By industry"><Bars caption="Signals by industry" items={tally((r) => r.industry ?? "Unknown")} /></Card>
        <Card title="By market"><Bars caption="Signals by market" items={tally((r) => country(r.countryCode))} /></Card>
      </div>
      <Card title="Account events and hypotheses">
        <Table caption="Signals" head={["Account", "Signal", "Hypothesis (not verified)", "Event date", "Freshness", "Confidence", "Review"]} rows={rows.slice(0, 50).map((r) => [
          <Link key="a" className="link" href={`/app/accounts/${r.signal.accountId}`}>{r.accountName}</Link>,
          <Link key="s" className="link" href={`/app/signals/${r.signal.id}`}>{human(r.signal.signalType)}</Link>,
          <em key="h" className="text-slate-700">{r.signal.opportunityHypothesis ?? "None recorded"}</em>, date(r.signal.eventDate), <Freshness key="f" at={r.signal.eventDate} />, percent(r.signal.confidence), <Status key="st" value={r.signal.status} />,
        ])} />
      </Card>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Competitor Intelligence" actions={can(ctx.role, "account:write") ? (
          <ApiForm small trigger="Add competitor" endpoint="competitors" fields={[
            { name: "name", label: "Competitor name", required: true },
            { name: "domain", label: "Domain" },
            { name: "positioning", label: "Market positioning (sourced)", type: "textarea", required: true },
            { name: "differentiators", label: "KAN differentiators", type: "lines" },
            { name: "sourceUrl", label: "Public source URL", type: "url" },
          ]} />
        ) : undefined}>
          {competitors.length ? (
            <Table caption="Competitors" head={["Competitor", "Positioning", "Differentiators", "Verified"]} rows={competitors.map((c) => [
              c.name, c.positioning, c.differentiators.join("; ") || "—", <Freshness key="v" at={c.lastVerifiedAt} />,
            ])} />
          ) : <Empty title="No competitor profiles tracked yet" />}
        </Card>
        <Card title="Webinars & Executive Events" actions={can(ctx.role, "campaign:write") ? (
          <ApiForm small trigger="Schedule event" endpoint="events" fields={[
            { name: "title", label: "Event title", required: true },
            { name: "eventType", label: "Type", type: "select", options: [["webinar", "Webinar"], ["executive_briefing", "Executive Briefing"], ["roundtable", "Roundtable"]] },
            { name: "startsAt", label: "Date & time", type: "datetime", required: true },
            { name: "serviceOfferingId", label: "Service", type: "select", options: services.map((s) => [s.id, s.name]) },
            { name: "marketCode", label: "Market (ISO)", value: "IN" },
          ]} />
        ) : undefined}>
          {events.length ? (
            <Table caption="Events" head={["Event", "Type", "Date", "Registration", "Status"]} rows={events.map((e) => [
              e.event.title, human(e.event.eventType), dateTime(e.event.startsAt),
              e.formSlug ? <Link key="f" className="link text-xs" href={`/inbound/${e.formSlug}`}>/inbound/{e.formSlug}</Link> : "—",
              <Status key="s" value={e.event.status} />,
            ])} />
          ) : <Empty title="No events scheduled" />}
        </Card>
      </div>
      <Card title="SEO & Editorial Content Strategy" className="mt-4" actions={can(ctx.role, "content:write") ? (
        <ApiForm small trigger="Add SEO topic" endpoint="seo/plans" fields={[
          { name: "topic", label: "Topic / Pillar", required: true },
          { name: "targetKeyword", label: "Target keyword", required: true },
          { name: "funnelStage", label: "Funnel stage", type: "select", options: [["awareness", "Awareness"], ["consideration", "Consideration"], ["decision", "Decision"]] },
          { name: "targetMonth", label: "Target month (YYYY-MM)", required: true, value: "2027-01" },
          { name: "serviceOfferingId", label: "Service", type: "select", options: services.map((s) => [s.id, s.name]) },
        ]} />
      ) : undefined}>
        {seoPlans.length ? (
          <Table caption="SEO plans" head={["Month", "Topic", "Keyword", "Stage", "Service", "Status"]} rows={seoPlans.map((s) => [
            s.plan.targetMonth, s.plan.topic, s.plan.targetKeyword, human(s.plan.funnelStage), s.serviceName ?? "All", <Status key="st" value={s.plan.status} />,
          ])} />
        ) : <Empty title="No SEO content plans recorded yet" />}
      </Card>
    </>
  );
}
