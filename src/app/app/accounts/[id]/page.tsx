import Link from "next/link";
import { AskAssistant } from "@/components/ask-assistant";
import { ActionButton, ApiForm, AutoRefresh } from "@/components/client";
import { country, options, ScoreBreakdown, signalOptions } from "@/components/domain";
import { Badge, Card, date, dateTime, Empty, Facts, Freshness, human, PageHeader, percent, Score, SourceLink, Status, Table } from "@/components/ui";
import { accountStatusEnum } from "@/db/schema";
import { load, pageSession, requireId } from "@/lib/page";
import { getBuyingCommittee, COMMITTEE_ROLE_LABELS } from "@/modules/accounts/committee";
import { getAccount } from "@/modules/accounts/service";
import { listRuns } from "@/modules/agents/runtime";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";
import { explainScoreDelta, listScoreOverrides } from "@/modules/scoring/service";
import { BUYING_COMMITTEE_ROLES } from "@/db/schema";

export default async function Account({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getAccount(ctx, id));
  const committee = await load(getBuyingCommittee(ctx, id));
  const scoreOverrides = await load(listScoreOverrides(ctx, id));
  const services = await load(listServices(ctx));
  const runs = can(ctx.role, "agent:read") ? (await load(listRuns(ctx))).filter((r) => r.run.parentObjectId === id) : [];
  const a = d.account;
  const write = can(ctx.role, "account:write");
  const verifiedFacts = d.facts.filter((f) => f.status === "verified" || f.status === "provider_reported");
  const hypothesisFacts = d.facts.filter((f) => f.status !== "verified" && f.status !== "provider_reported");
  const missingAttributes = [
    a.countryCode ? null : "Country",
    a.industry ? null : "Industry",
    a.employeeBand ? null : "Employee band",
    a.revenueBand ? null : "Revenue band",
    a.technologies.length ? null : "Technology stack",
    d.contacts.length ? null : "Verified contacts",
  ].filter((x): x is string => Boolean(x));
  const scoreDelta = d.latestScore ? explainScoreDelta(d.latestScore, d.scores[1] ?? null) : null;
  return (
    <>
      <PageHeader title={a.legalName} crumbs={[["Accounts", "/app/accounts"]]} description={<span className="flex flex-wrap gap-2">{a.primaryDomain ?? "No domain"} <Status value={a.status} /> <Score score={d.latestScore?.totalScore ?? null} label={d.latestScore?.label} /></span>}>
        {can(ctx.role, "agent:run") && <ActionButton variant="primary" label="Run research" endpoint={`accounts/${id}/research`} success="Research started." />}
        {can(ctx.role, "agent:run") && <ActionButton label="Enrich contacts" endpoint={`accounts/${id}/enrich`} success="Enrichment started." />}
        {write && <ApiForm trigger="Change status" endpoint={`accounts/${id}/status`} fields={[{ name: "status", label: "Status", type: "select", required: true, options: options(accountStatusEnum.enumValues), value: a.status }, { name: "reason", label: "Reason", required: true }]} />}
        {write && <ApiForm trigger="Add signal" endpoint="signals" extra={{ accountId: id }} fields={[
          { name: "signalType", label: "Type", type: "select", required: true, options: signalOptions }, { name: "title", label: "Title", required: true }, { name: "neutralSummary", label: "Neutral summary of the source", type: "textarea", required: true },
          { name: "opportunityHypothesis", label: "Opportunity hypothesis (optional)" }, { name: "sourceName", label: "Source name", required: true }, { name: "sourceUrl", label: "Source URL", type: "url", required: true }, { name: "publishedAt", label: "Published", type: "date", required: true },
          { name: "relevantServiceIds", label: "Relevant services", type: "multi", options: services.map((s) => [s.id, s.name]) },
        ]} />}
      </PageHeader>
      <AutoRefresh active={runs.some((r) => r.run.status === "queued" || r.run.status === "running")} />
      <nav aria-label="Account sections" className="mb-4 flex flex-wrap gap-2 text-sm">{["summary", "score", "committee", "contacts", "signals", "activity"].map((s) => <a key={s} className="btn btn-sm" href={`#${s}`}>{human(s)}</a>)}</nav>
      <div className="space-y-4">
        <div id="summary" className="grid gap-4 lg:grid-cols-2">
          <Card title="Profile & Missing Information">
            <Facts items={[["Country", country(a.countryCode)], ["Industry", a.industry], ["Employee band", a.employeeBand], ["Revenue band", a.revenueBand], ["Technologies", a.technologies.join(", ") || "Unknown"], ["Source confidence", percent(a.dataConfidence)], ["Last researched", <Freshness key="f" at={a.lastResearchedAt} />], ["Missing fields", missingAttributes.join(", ") || "None"]]} />
          </Card>
          <Card title="Verified Facts vs AI Hypotheses">
            {d.facts.length ? (
              <div className="space-y-4 text-sm">
                <div>
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-emerald-800">Verified / Source-Backed Facts ({verifiedFacts.length})</h3>
                  {verifiedFacts.length ? (
                    <ul className="space-y-2">{verifiedFacts.map((f) => <li key={f.id}><span className="flex flex-wrap items-center gap-2"><strong>{f.factKey}</strong><Status value={f.status} /><Badge>{percent(f.confidence)}</Badge></span><span>{f.value}</span><span className="block text-xs text-slate-600">Evidence: {f.evidenceIds.map((e) => { const n = d.sources.findIndex((s) => s.id === e); return <a key={e} className="link mr-2" href={`#source-${e}`}>source {n + 1}</a>; })}</span></li>)}</ul>
                  ) : <p className="text-xs text-slate-600">No verified facts recorded yet.</p>}
                </div>
                <div className="border-t border-slate-200 pt-2">
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-800">AI Hypotheses & Unverified Inferences ({hypothesisFacts.length})</h3>
                  {hypothesisFacts.length ? (
                    <ul className="space-y-2">{hypothesisFacts.map((f) => <li key={f.id}><span className="flex flex-wrap items-center gap-2"><strong>{f.factKey}</strong><Status value={f.status} /><Badge tone="warn">Hypothesis — confirm before use</Badge></span><span>{f.value}</span></li>)}</ul>
                  ) : <p className="text-xs text-slate-600">None.</p>}
                </div>
              </div>
            ) : <Empty title="Not researched yet">Run research to collect source-backed facts.</Empty>}
          </Card>
          <Card title="Sources and provenance" className="lg:col-span-2">
            <Table caption="Sources" head={["#", "Source", "What it says", "Published", "Retrieved", "Confidence", "Usage note"]} rows={d.sources.map((s, i) => [
              <span key="i" id={`source-${s.id}`}>{i + 1}</span>, <SourceLink key="l" url={s.sourceUrl} name={s.provider} />, s.summary ?? "—", date(s.publishedAt), dateTime(s.retrievedAt), percent(s.confidence), <span key="u" className="text-xs">{s.usageNote?.split("|").at(-1)}</span>,
            ])} />
          </Card>
        </div>
        <div id="score"><Card title="Service fit and score" actions={write && d.latestScore ? (
          <ApiForm small trigger="Override score / Disqualify" endpoint={`accounts/${id}/score/override`} fields={[
            { name: "score", label: "Override score (0-100)", type: "number", required: true, value: d.latestScore.totalScore },
            { name: "label", label: "Qualification status", type: "select", required: true, options: ["Sales-ready", "MQL / Qualified", "Nurture", "Research", "Disqualified"].map((v) => [v, v]) },
            { name: "disqualificationReason", label: "Disqualification reason (if Disqualified)" },
            { name: "reason", label: "Audit reason", required: true },
          ]} />
        ) : undefined}>
          {d.latestScore ? (
            <>
              <ScoreBreakdown dimensions={d.latestScore.dimensions} explanation={d.latestScore.explanation} confidence={d.latestScore.confidence} version={d.latestScore.scoreVersion} calculatedAt={dateTime(d.latestScore.createdAt)} />
              {scoreDelta && <p className="mt-2 text-xs text-slate-700"><strong>Change trace:</strong> {scoreDelta}</p>}
            </>
          ) : <Empty title="Not scored">Activate an ICP to score this account.</Empty>}
          {d.scores.length > 1 && <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">Score history</summary><ul className="mt-1">{d.scores.map((s) => <li key={s.id}>{dateTime(s.createdAt)}: {s.totalScore} ({s.label})</li>)}</ul></details>}
          {scoreOverrides.length > 0 && <details className="mt-2 text-sm"><summary className="cursor-pointer font-medium">Manual overrides ({scoreOverrides.length})</summary><ul className="mt-1 space-y-1 text-xs">{scoreOverrides.map((o) => <li key={o.override.id}>{dateTime(o.override.createdAt)} by {o.actor ?? "User"}: {o.override.previousScore} → {o.override.overrideScore} ({o.override.overrideLabel}) — {o.override.reason}</li>)}</ul></details>}
        </Card></div>
        <div id="committee"><Card title={`Buying Committee Map (${committee.coveragePercent}% coverage)`} actions={can(ctx.role, "contact:write") ? (
          <ApiForm small trigger="Map role" endpoint={`accounts/${id}/committee`} fields={[
            { name: "role", label: "Buying role", type: "select", required: true, options: BUYING_COMMITTEE_ROLES.map((r) => [r, COMMITTEE_ROLE_LABELS[r]]) },
            { name: "contactId", label: "Contact (leave blank to log gap)", type: "select", options: d.contacts.map((c) => [c.id, `${can(ctx.role, "contact:read_pii") ? c.name : c.name.split(" ")[0]} (${c.jobTitle ?? "Unknown"})`]) },
            { name: "status", label: "Status", type: "select", options: [["identified", "Identified"], ["verified", "Verified"], ["gap", "Gap"]] },
            { name: "evidence", label: "Evidence / source" },
            { name: "notes", label: "Relationship notes" },
          ]} />
        ) : undefined}>
          {committee.members.length ? (
            <Table caption="Buying committee" head={["Role", "Contact", "Title", "Status", "Evidence & Notes", ""]} rows={committee.members.map((m) => [
              COMMITTEE_ROLE_LABELS[m.member.role as (typeof BUYING_COMMITTEE_ROLES)[number]] ?? human(m.member.role),
              m.contactName ?? "Unassigned (Gap)",
              m.jobTitle ?? "—",
              <Status key="st" value={m.member.status} />,
              <span key="n" className="text-xs text-slate-600">{[m.member.evidence, m.member.notes].filter(Boolean).join(" · ") || "—"}</span>,
              can(ctx.role, "contact:write") ? <ActionButton key="rm" small label="Remove" endpoint={`committee/${m.member.id}/remove`} /> : "",
            ])} />
          ) : <Empty title="No buying committee roles mapped yet" />}
          {committee.recommendedResearchGaps.length > 0 && (
            <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <p className="font-semibold">Recommended committee research gaps (never fabricate contacts):</p>
              <ul className="mt-1 list-disc pl-4">{committee.recommendedResearchGaps.map((g) => <li key={g.role}><strong>{g.label}:</strong> {g.recommendation}</li>)}</ul>
            </div>
          )}
        </Card></div>
        <div id="contacts"><Card title="Contacts" actions={can(ctx.role, "contact:write") ? <ApiForm small trigger="Add contact" endpoint="contacts" extra={{ accountId: id }} fields={[{ name: "fullName", label: "Full name", required: true }, { name: "jobTitle", label: "Job title" }, { name: "businessEmail", label: "Business email", type: "email" }, { name: "countryCode", label: "Country code" }, { name: "sourceNote", label: "Where did this come from?", required: true }]} /> : undefined}>
          <Table caption="Contacts" head={["Name", "Role", "Verification", "Confidence"]} rows={d.contacts.map((c) => [<Link key="l" className="link" href={`/app/contacts/${c.id}`}>{can(ctx.role, "contact:read_pii") ? c.name : `${c.name.split(" ")[0]} •••`}</Link>, c.jobTitle ?? "Unknown", <Status key="s" value={c.verification} />, percent(c.confidence)])} />
        </Card></div>
        {can(ctx.role, "agent:run") && <div id="assistant"><Card title="Ask the context assistant"><AskAssistant accountId={id} /></Card></div>}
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
