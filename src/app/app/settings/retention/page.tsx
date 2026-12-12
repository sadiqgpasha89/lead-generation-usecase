import { ApiForm } from "@/components/client";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, Empty, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { getRetention } from "@/modules/retention/service";

export const metadata = { title: "Data retention" };

export default async function Retention() {
  const { ctx } = await pageSession();
  const r = await load(getRetention(ctx));
  const owner = ctx.role === "owner";
  return (
    <>
      <PageHeader title="Data retention" description="Delete old operational data on a schedule. Every class is off until you enable it. Previews change nothing. The audit log, suppression list and consent records are never deleted here.">
        {can(ctx.role, "settings:manage") && (<>
          <ApiForm primary trigger="Preview deletions" submit="Run preview" endpoint="retention/run" extra={{ dryRun: true }} success="Preview recorded in the history below." fields={[]} />
          <ApiForm trigger="Run retention now" submit="Delete expired data" endpoint="retention/run" extra={{ dryRun: false }} success="Retention run completed." fields={[{ name: "reason", label: "Reason", required: true }]} />
        </>)}
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Legal hold" actions={r.legalHold
          ? (owner ? <ApiForm small trigger="Release hold" endpoint="retention/legal-hold" extra={{ on: false }} fields={[{ name: "reason", label: "Reason for release", required: true }]} /> : undefined)
          : <ApiForm small trigger="Place legal hold" endpoint="retention/legal-hold" extra={{ on: true }} fields={[{ name: "reason", label: "Reason", required: true }]} />}>
          {r.legalHold
            ? <p className="text-sm"><Badge tone="warn">In force</Badge> All deletions, including scheduled runs and reply-content redaction, are suspended. {r.legalHold.reason} (since {dateTime(r.legalHold.since)}). Only an owner can release it.</p>
            : <p className="text-sm text-slate-600">No hold. Place one to stop every automatic deletion while data must be preserved.</p>}
        </Card>
        <Card title="Policies">
          <Table caption="Retention policies" head={["Data", "What is deleted", "Keep for", "Status", ""]} rows={r.classes.map((c) => [
            <span key="l" className="font-medium">{c.label}</span>, <span key="d" className="text-sm">{c.description}</span>, `${c.days} days (minimum ${c.minDays})`,
            <Badge key="s" tone={c.enabled ? "good" : "neutral"}>{c.enabled ? "Enabled" : "Off"}</Badge>,
            can(ctx.role, "settings:manage") ? <ApiForm key="e" small trigger="Change" endpoint="retention/policy" extra={{ dataClass: c.id }} fields={[
              { name: "days", label: `Keep for (days, at least ${c.minDays})`, type: "number", required: true, value: c.days }, { name: "enabled", label: "Delete data older than this automatically", type: "checkbox", value: c.enabled }, { name: "reason", label: "Reason", required: true },
            ]} /> : null,
          ])} />
          <p className="mt-2 text-sm text-slate-600">Reply content is redacted after {r.replyRetentionDays} days; change that on the Organization page. Deletion is bounded per run, so a large backlog clears over several daily runs.</p>
        </Card>
        <Card title="Recent runs">
          {r.runs.length ? (
            <Table caption="Retention runs" head={["When", "Trigger", "Kind", "Result", "Deleted / matched"]} rows={r.runs.map((x) => [
              dateTime(x.startedAt), x.trigger, x.dryRun ? "Preview" : "Deletion", <Badge key="s" tone={x.status === "completed" ? "good" : "warn"}>{x.status === "completed" ? "Completed" : "Blocked by legal hold"}</Badge>,
              <ul key="r" className="text-xs">{x.results.map((y) => <li key={y.dataClass}>{y.dataClass}: {y.deleted} / {y.matched}</li>)}</ul>,
            ])} />
          ) : <Empty title="No runs yet">Enable a class and run a preview to see what would be deleted.</Empty>}
        </Card>
      </div>
    </>
  );
}
