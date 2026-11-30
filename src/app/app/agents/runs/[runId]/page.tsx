import Link from "next/link";
import { ActionButton, AutoRefresh } from "@/components/client";
import { Card, dateTime, Facts, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { getRun } from "@/modules/agents/runtime";
import { can } from "@/modules/governance/permissions";

const LINKS: Record<string, string> = { account: "/app/accounts", icp_profile: "/app/icp" };

export default async function Run({ params }: { params: Promise<{ runId: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).runId);
  const { run, steps } = await load(getRun(ctx, id));
  const live = ["queued", "running", "waiting_approval"].includes(run.status);
  const duration = run.startedAt && run.finishedAt ? `${((run.finishedAt.getTime() - run.startedAt.getTime()) / 1000).toFixed(1)} s` : "—";
  const base = run.parentObjectType ? LINKS[run.parentObjectType] : undefined;
  return (
    <>
      <PageHeader title={run.workflowName} crumbs={[["Agent Runs", "/app/agents"]]} description={<Status value={run.status} />}>
        {live && can(ctx.role, "agent:run") && <ActionButton label="Cancel" endpoint={`agent-runs/${id}/cancel`} confirm="Stops future steps. A step already in progress may still finish, and completed effects are kept." />}
        {run.status === "failed" && can(ctx.role, "agent:run") && <ActionButton variant="primary" label="Retry" endpoint={`agent-runs/${id}/retry`} confirm="Re-runs safely: completed effects are not repeated." />}
      </PageHeader>
      <AutoRefresh active={live} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Run">
          <Facts items={[["Run id", <code key="i" className="text-xs">{run.id}</code>], ["Workflow id", <code key="w" className="text-xs">{run.workflowRunId ?? "Inline execution"}</code>], ["Provider / model", run.provider ? `${run.provider} / ${run.model}` : "No model step"], ["Prompt version", run.promptVersion ?? "—"], ["Tokens", `${run.tokenUsage.input} in, ${run.tokenUsage.output} out`], ["Estimated cost", `$${run.estimatedCost.toFixed(4)}`], ["Started", dateTime(run.startedAt)], ["Duration", duration], ["Attempt", run.attempt], ["Subject", base && run.parentObjectId ? <Link key="s" className="link" href={`${base}/${run.parentObjectId}`}>Open record</Link> : (run.parentObjectType ?? "—")], ["Error", run.errorCode ? `${run.errorCode}: ${run.errorSafeMessage}` : "None"]]} />
        </Card>
        <Card title="Result summary"><pre className="overflow-x-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(run.outputSummary, null, 2)}</pre><p className="mt-2 text-xs text-slate-600">Only counts, identifiers and short notes are shown. Model reasoning is never exposed.</p></Card>
        <Card title="Agent steps" className="lg:col-span-2">
          <Table caption="Steps" empty="This workflow had no model steps." head={["Step", "Agent", "State", "Model", "Prompt", "Tokens", "Started", "Error"]} rows={steps.map((s) => [s.stepKey, s.agentId ?? "—", <Status key="s" value={s.stepStatus} />, s.model ?? "—", s.promptVersion ?? "—", s.tokenUsage ? s.tokenUsage.input + s.tokenUsage.output : 0, dateTime(s.startedAt), s.errorCode ?? "—"])} />
        </Card>
      </div>
    </>
  );
}
