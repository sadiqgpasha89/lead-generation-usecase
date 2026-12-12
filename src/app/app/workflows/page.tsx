import Link from "next/link";
import { ActionButton, ApiForm } from "@/components/client";
import { Badge, Card, dateTime, Empty, human, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listAudiences } from "@/modules/audiences/service";
import { can } from "@/modules/governance/permissions";
import { listTopics } from "@/modules/intent/service";
import { SIGNAL_TYPES } from "@/modules/signals/service";
import { listAssignableUsers, listRuns, listTasks, listWorkflows, runsQuery, TRIGGERS, tasksQuery } from "@/modules/workflows/service";
import { definitionFields } from "./fields";

export const metadata = { title: "Workflows" };
const TONE = { active: "good", paused: "warn", draft: "neutral", archived: "neutral" } as const;
const RUN_TONE = { succeeded: "good", pending: "info", awaiting_approval: "warn", failed: "warn", dead: "bad", rate_limited: "warn", cancelled: "neutral" } as const;

export default async function WorkflowsPage() {
  const { ctx } = await pageSession();
  const manage = can(ctx.role, "workflow:manage");
  const [rules, tasks, runs] = await Promise.all([load(listWorkflows(ctx)), load(listTasks(ctx, tasksQuery.parse({ limit: 25 }))), load(listRuns(ctx, runsQuery.parse({ limit: 15 })))]);
  const opts = manage ? {
    audiences: (await load(listAudiences(ctx))).filter((a) => a.kind === "static" && !a.archivedAt).map((a): [string, string] => [a.id, a.name]),
    users: (await load(listAssignableUsers(ctx))).map((u): [string, string] => [u.userId, u.name ?? "Unnamed member"]),
    topics: (await load(listTopics(ctx))).map((t): [string, string] => [t.id, t.name]), signalTypes: SIGNAL_TYPES,
  } : null;
  return (
    <>
      <PageHeader title="Workflows" description="Rules that react to accepted signals and rising intent. Actions are internal only: tasks, audiences, owner assignment and contact enrichment. Nothing here sends email or calls an outside system.">
        {opts && TRIGGERS.map((t, i) => (
          <ApiForm key={t} primary={i === 0} trigger={`New ${human(t).toLowerCase()} workflow`} endpoint="workflows" redirectTo="/app/workflows/{id}" extra={{ trigger: t }} fields={[
            { name: "name", label: "Name", required: true }, { name: "description", label: "Description" },
            { name: "maxRunsPerHour", label: "Maximum runs per hour", type: "number", value: 20 }, ...definitionFields(t, opts),
          ]} />
        ))}
      </PageHeader>
      <div className="space-y-4">
        <Card title="Workflows">
          {rules.length ? (
            <Table caption="Workflows" head={["Name", "Trigger", "Status", "Live version", "Runs (7d)", "Failing"]} rows={rules.map((r) => [
              <Link key="n" className="link" href={`/app/workflows/${r.id}`}>{r.name}</Link>, human(r.trigger), <Badge key="s" tone={TONE[r.status as keyof typeof TONE] ?? "neutral"}>{human(r.status)}</Badge>,
              r.activeVersion ? `v${r.activeVersion} of ${r.latestVersion}` : `Not live (v${r.latestVersion})`, r.runs7d, r.failing,
            ])} />
          ) : <Empty title="No workflows yet">{manage ? "Create one above. It stays a draft until you activate it." : "Ask a marketing manager or administrator to create one."}</Empty>}
        </Card>
        <Card title="Open tasks">
          <Table caption="Open workflow tasks" empty="No open tasks." head={["Task", "Account", "Assigned", "Created", ""]} rows={tasks.map((t) => [
            <span key="t"><span className="font-medium">{t.title}</span>{t.body && <span className="block text-xs text-slate-600">{t.body}</span>}</span>,
            <Link key="a" className="link" href={`/app/accounts/${t.accountId}`}>{t.accountName}</Link>, t.assignment === "you" ? "You" : t.assignment === "unassigned" ? "Unassigned" : "Teammate", dateTime(t.createdAt),
            <ActionButton key="c" small label="Mark done" endpoint={`workflows/tasks/${t.id}/complete`} success="Task completed." />,
          ])} />
        </Card>
        <Card title="Recent runs" actions={manage ? <ActionButton small label="Process queue" endpoint="workflows/process" success="Queue processed." /> : undefined}>
          <Table caption="Recent workflow runs" empty="No runs yet." head={["When", "Workflow", "Account", "Status", "Detail"]} rows={runs.map((r) => [
            dateTime(r.createdAt), <Link key="w" className="link" href={`/app/workflows/${r.workflowId}`}>{r.workflowName}</Link>, r.accountName,
            <Badge key="s" tone={RUN_TONE[r.status as keyof typeof RUN_TONE] ?? "neutral"}>{human(r.status)}</Badge>, r.errorCode ? human(r.errorCode.toLowerCase()) : r.event.summary,
          ])} />
        </Card>
      </div>
    </>
  );
}
