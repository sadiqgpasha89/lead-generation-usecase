import Link from "next/link";
import { ActionButton, ApiForm, AutoRefresh } from "@/components/client";
import { country, options, ScoreBreakdown, signalOptions } from "@/components/domain";
import { Badge, Card, date, dateTime, Empty, Facts, Freshness, human, PageHeader, percent, Score, SourceLink, Status, Table } from "@/components/ui";
import { accountStatusEnum } from "@/db/schema";
import { load, pageSession, requireId } from "@/lib/page";
import { getAccount } from "@/modules/accounts/service";
import { listRuns } from "@/modules/agents/runtime";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";

export default async function Account({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getAccount(ctx, id));
  const services = await load(listServices(ctx));
  const runs = can(ctx.role, "agent:read") ? (await load(listRuns(ctx))).filter((r) => r.run.parentObjectId === id) : [];
  const a = d.account;
  const write = can(ctx.role, "account:write");
  return (
    <>
      <PageHeader title={a.legalName} crumbs={[["Accounts", "/app/accounts"]]} description={<span className="flex flex-wrap gap-2">{a.primaryDomain ?? "No domain"} <Status value={a.status} /> <Score score={d.latestScore?.totalScore ?? null} label={d.latestScore?.label} /></span>}>
        {can(ctx.role, "agent:run") && <ActionButton variant="primary" label="Run research" endpoint={`accounts/${id}/research`} success="Research started." />}
        {write && <ApiForm trigger="Change status" endpoint={`accounts/${id}/status`} fields={[{ name: "status", label: "Status", type: "select", required: true, options: options(accountStatusEnum.enumValues), value: a.status }, { name: "reason", label: "Reason", required: true }]} />}
        {write && <ApiForm trigger="Add signal" endpoint="signals" extra={{ accountId: id }} fields={[
          { name: "signalType", label: "Type", type: "select", required: true, options: signalOptions }, { name: "title", label: "Title", required: true }, { name: "neutralSummary", label: "Neutral summary of the source", type: "textarea", required: true },
          { name: "opportunityHypothesis", label: "Opportunity hypothesis (optional)" }, { name: "sourceName", label: "Source name", required: true }, { name: "sourceUrl", label: "Source URL", type: "url", required: true }, { name: "publishedAt", label: "Published", type: "date", required: true },
          { name: "relevantServiceIds", label: "Relevant services", type: "multi", options: services.map((s) => [s.id, s.name]) },
        ]} />}
      </PageHeader>
      <AutoRefresh active={runs.some((r) => r.run.status === "queued" || r.run.status === "running")} />
      <nav aria-label="Account sections" className="mb-4 flex flex-wrap gap-2 text-sm">{["summary", "score", "contacts", "signals", "activity"].map((s) => <a key={s} className="btn btn-sm" href={`#${s}`}>{human(s)}</a>)}</nav>
      <div className="space-y-4">
        <div id="summary" className="grid gap-4 lg:grid-cols-2">
          <Card title="Profile">
            <Facts items={[["Country", country(a.countryCode)], ["Industry", a.industry], ["Employee band", a.employeeBand], ["Revenue band", a.revenueBand], ["Technologies", a.technologies.join(", ") || "Unknown"], ["Source confidence", percent(a.dataConfidence)], ["Last researched", <Freshness key="f" at={a.lastResearchedAt} />]]} />
          </Card>
          <Card title="Researched facts">
            {d.facts.length ? <ul className="space-y-2 text-sm">{d.facts.map((f) => <li key={f.id}><span className="flex flex-wrap items-center gap-2"><strong>{f.factKey}</strong><Status value={f.status} /><Badge>{percent(f.confidence)}</Badge></span><span>{f.value}</span><span className="block text-xs text-slate-600">Evidence: {f.evidenceIds.length ? f.evidenceIds.map((e) => { const n = d.sources.findIndex((s) => s.id === e); return <a key={e} className="link mr-2" href={`#source-${e}`}>source {n + 1}</a>; }) : "none (treat as inference)"}</span></li>)}</ul> : <Empty title="Not researched yet">Run research to collect source-backed facts.</Empty>}
          </Card>
          <Card title="Sources and provenance" className="lg:col-span-2">
            <Table caption="Sources" head={["#", "Source", "What it says", "Published", "Retrieved", "Confidence", "Usage note"]} rows={d.sources.map((s, i) => [
              <span key="i" id={`source-${s.id}`}>{i + 1}</span>, <SourceLink key="l" url={s.sourceUrl} name={s.provider} />, s.summary ?? "—", date(s.publishedAt), dateTime(s.retrievedAt), percent(s.confidence), <span key="u" className="text-xs">{s.usageNote?.split("|").at(-1)}</span>,
            ])} />
          </Card>
        </div>
        <div id="score"><Card title="Service fit and score">
          {d.latestScore ? <ScoreBreakdown dimensions={d.latestScore.dimensions} explanation={d.latestScore.explanation} confidence={d.latestScore.confidence} version={d.latestScore.scoreVersion} calculatedAt={dateTime(d.latestScore.createdAt)} /> : <Empty title="Not scored">Activate an ICP to score this account.</Empty>}
          {d.scores.length > 1 && <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">Score history</summary><ul className="mt-1">{d.scores.map((s) => <li key={s.id}>{dateTime(s.createdAt)}: {s.totalScore} ({s.label})</li>)}</ul></details>}
        </Card></div>
        <div id="contacts"><Card title="Contacts" actions={can(ctx.role, "contact:write") ? <ApiForm small trigger="Add contact" endpoint="contacts" extra={{ accountId: id }} fields={[{ name: "fullName", label: "Full name", required: true }, { name: "jobTitle", label: "Job title" }, { name: "businessEmail", label: "Business email", type: "email" }, { name: "countryCode", label: "Country code" }, { name: "sourceNote", label: "Where did this come from?", required: true }]} /> : undefined}>
          <Table caption="Contacts" head={["Name", "Role", "Verification", "Confidence"]} rows={d.contacts.map((c) => [<Link key="l" className="link" href={`/app/contacts/${c.id}`}>{can(ctx.role, "contact:read_pii") ? c.name : `${c.name.split(" ")[0]} •••`}</Link>, c.jobTitle ?? "Unknown", <Status key="s" value={c.verification} />, percent(c.confidence)])} />
        </Card></div>
        <div id="signals"><Card title="Signals">
          <Table caption="Signals" head={["Signal", "Event date", "Confidence", "Review"]} rows={d.signals.map((s) => [<Link key="l" className="link" href={`/app/signals/${s.id}`}>{s.title}</Link>, date(s.eventDate), percent(s.confidence), <Status key="s" value={s.status} />])} />
        </Card></div>
        <div id="activity" className="grid gap-4 lg:grid-cols-3">
          <Card title="Campaign activity"><Table caption="Campaigns" head={["Campaign", "Status"]} rows={d.campaigns.map((c) => [<Link key="l" className="link" href={`/app/campaigns/${c.id}`}>{c.name}</Link>, <Status key="s" value={c.status} />])} /></Card>
          <Card title="Opportunities"><Table caption="Opportunities" head={["Opportunity", "Stage"]} rows={d.opportunities.map((o) => [<Link key="l" className="link" href={`/app/sales/opportunities/${o.id}`}>{o.name}</Link>, <Status key="s" value={o.stage} />])} /></Card>
          <Card title="Research runs"><Table caption="Runs" head={["Started", "Status"]} rows={runs.map((r) => [<Link key="l" className="link" href={`/app/agents/runs/${r.run.id}`}>{dateTime(r.run.createdAt)}</Link>, <Status key="s" value={r.run.status} />])} /></Card>
        </div>
      </div>
    </>
  );
}
