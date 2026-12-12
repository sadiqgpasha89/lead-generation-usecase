import Link from "next/link";
import { ActionButton, ApiForm } from "@/components/client";
import { Badge, Card, dateTime, Empty, Filters, human, PageHeader, Select, Table, TextFilter } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { accountStatusEnum } from "@/db/schema";
import { accountQuery, listAccounts } from "@/modules/accounts/service";
import { listAudiences } from "@/modules/audiences/service";
import { can } from "@/modules/governance/permissions";
import { listTopics } from "@/modules/intent/service";
import { SIGNAL_TYPES } from "@/modules/signals/service";
import { describeAction, dryRun, dryRunInput, getWorkflow, listAssignableUsers, listRuns, runsQuery } from "@/modules/workflows/service";
import { definitionFields } from "../fields";

export const metadata = { title: "Workflow" };
const RUN_TONE = { succeeded: "good", pending: "info", awaiting_approval: "warn", failed: "warn", dead: "bad", rate_limited: "warn", cancelled: "neutral" } as const;

export default async function WorkflowPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const manage = can(ctx.role, "workflow:manage");
  const { workflow: w, versions } = await load(getWorkflow(ctx, id));
  const runs = await load(listRuns(ctx, runsQuery.parse({ workflowId: id, limit: 25 })));
  const accountList = await load(listAccounts(ctx, accountQuery.parse({})));
  const preview = p.accountId ? await load(dryRun(ctx, id, dryRunInput.parse({
    accountId: p.accountId, version: p.version ? Number(p.version) : undefined, signalType: p.signalType || undefined, confidence: p.confidence ? Number(p.confidence) : undefined,
    score: p.score ? Number(p.score) : undefined, trend: p.trend || undefined, topicId: p.topicId || undefined, toStatus: p.toStatus || undefined,
  }))) : null;
  const opts = manage ? {
    audiences: (await load(listAudiences(ctx))).filter((a) => a.kind === "static" && !a.archivedAt).map((a): [string, string] => [a.id, a.name]),
    users: (await load(listAssignableUsers(ctx))).map((u): [string, string] => [u.userId, u.name ?? "Unnamed member"]),
    topics: (await load(listTopics(ctx))).map((t): [string, string] => [t.id, t.name]), signalTypes: SIGNAL_TYPES,
  } : null;
  return (
    <>
      <PageHeader title={w.name} crumbs={[["Workflows", "/app/workflows"]]} description={<span className="flex flex-wrap items-center gap-2"><Badge tone={w.status === "active" ? "good" : w.status === "paused" ? "warn" : "neutral"}>{human(w.status)}</Badge>{human(w.trigger)} · live version {w.activeVersion ? `v${w.activeVersion}` : "none"} · max {w.maxRunsPerHour} runs/hour</span>}>
        {manage && w.status === "active" && <ActionButton label="Pause" endpoint={`workflows/${id}/pause`} success="Workflow paused." />}
        {manage && w.status !== "active" && <ActionButton variant="primary" label={w.status === "paused" ? "Resume latest version" : "Activate latest version"} endpoint={`workflows/${id}/activate`} confirm="Activating lets this workflow create tasks, change audiences and start enrichment on matching accounts. Continue?" success="Workflow is live." />}
        {manage && opts && <ApiForm trigger="Save new version" endpoint={`workflows/${id}/versions`} fields={[{ name: "note", label: "What changed" }, ...definitionFields(w.trigger, opts)]} success="Version saved. Activate it to use it." />}
      </PageHeader>
      <div className="space-y-4">
        <Card title="Versions">
          <Table caption="Workflow versions" head={["Version", "Saved", "Note", "Conditions", "Actions", ""]} rows={versions.map((v) => [
            `v${v.version}${v.version === w.activeVersion ? " (live)" : ""}`, dateTime(v.createdAt), v.note ?? "—",
            <code key="c" className="text-xs">{JSON.stringify(v.definition.conditions)}</code>, <ul key="a" className="text-sm">{v.definition.actions.map((a, i) => <li key={i}>{describeAction(a)}</li>)}</ul>,
            manage && v.version !== w.activeVersion ? <ActionButton key="x" small label={w.activeVersion && v.version < w.activeVersion ? "Roll back to this" : "Activate"} endpoint={`workflows/${id}/activate`} body={{ version: v.version }} confirm={`Make v${v.version} the live version?`} success="Version is live." /> : null,
          ])} />
        </Card>
        <Card title="Dry run">
          <p className="mb-2 text-sm text-slate-600">Check what a version would do for a real account and a hypothetical event. Nothing is changed.</p>
          <Filters action={`/app/workflows/${id}`}>
            <Select name="accountId" label="Account" value={p.accountId} any={null} options={accountList.rows.map((a): [string, string] => [a.id, a.name])} />
            <Select name="version" label="Version" value={p.version} any="Live" options={versions.map((v): [string, string] => [String(v.version), `v${v.version}`])} />
            {w.trigger === "signal_accepted" ? (<>
              <Select name="signalType" label="Signal type" value={p.signalType} options={SIGNAL_TYPES.map((s): [string, string] => [s, human(s)])} />
              <TextFilter name="confidence" label="Confidence (0–1)" type="number" value={p.confidence} />
            </>) : w.trigger === "account_status_changed" ? (
              <Select name="toStatus" label="Moved to" value={p.toStatus} options={accountStatusEnum.enumValues.map((v): [string, string] => [v, human(v)])} />
            ) : w.trigger === "contact_coverage_gap" ? null : (<>
              <TextFilter name="score" label="Intent score" type="number" value={p.score} />
              <Select name="trend" label="Trend" value={p.trend} options={[["new", "New"], ["rising", "Rising"], ["stable", "Stable"], ["declining", "Declining"]]} />
            </>)}
          </Filters>
          {preview && (
            <div className="mt-3 text-sm">
              <p className="font-medium">{preview.matched ? `Would run (v${preview.version})` : `Would not run (v${preview.version})`}</p>
              <ul className="mt-1 list-disc pl-5">{preview.checks.map((c) => <li key={c.name}>{c.ok ? "Pass" : "Fail"}: {human(c.name)} — {c.detail}</li>)}</ul>
              {preview.wouldRun.length > 0 && <p className="mt-1">Then: {preview.wouldRun.join("; ")}</p>}
            </div>
          )}
        </Card>
        <Card title="Runs">
          {runs.length ? (
            <Table caption="Workflow runs" head={["When", "Account", "Version", "Status", "Attempts", "Actions", ""]} rows={runs.map((r) => [
              dateTime(r.createdAt), <Link key="a" className="link" href={`/app/accounts/${r.accountId}`}>{r.accountName}</Link>, `v${r.version}`,
              <Badge key="s" tone={RUN_TONE[r.status as keyof typeof RUN_TONE] ?? "neutral"}>{human(r.status)}</Badge>, r.attempts,
              <ul key="r" className="text-xs">{r.results.map((x) => <li key={x.index}>{human(x.type)}: {x.detail}</li>)}{r.errorCode && <li>Error code: {r.errorCode}</li>}</ul>,
              manage && (r.status === "failed" || r.status === "dead") ? <ActionButton key="t" small label="Retry" endpoint={`workflows/runs/${r.id}/retry`} success="Retried." /> : null,
            ])} />
          ) : <Empty title="No runs yet">A run is recorded whenever an event matches the live version.</Empty>}
        </Card>
      </div>
    </>
  );
}
