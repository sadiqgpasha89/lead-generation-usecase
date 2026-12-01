import Link from "next/link";
import { ActionButton } from "@/components/client";
import { Badge, Card, dateTime, Empty, human, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { listAlerts, listDeadLetters } from "@/modules/operations/service";

export const metadata = { title: "Operations & Recovery" };

export default async function OperationsPage() {
  const { ctx } = await pageSession();
  const alerts = await load(listAlerts(ctx));
  const dlq = can(ctx.role, "agent:read") ? await load(listDeadLetters(ctx)) : [];
  const canOperate = can(ctx.role, "agent:run");

  return (
    <>
      <PageHeader
        title="Operations & Recovery"
        description="Operational alerts, correlation tracing, and dead-letter recovery queue for failed workflows and outbound deliveries."
      />
      <div className="space-y-6">
        <Card title="Operational Alerts" actions={<Badge tone={alerts.some((a) => a.status === "open") ? "warn" : "good"}>{alerts.filter((a) => a.status === "open").length} open</Badge>}>
          {alerts.length ? (
            <Table
              caption="Operational alerts"
              head={["Time", "Severity", "Category", "Title & Message", "Correlation ID", "Status", "Actions"]}
              rows={alerts.map((a) => [
                dateTime(a.createdAt),
                <Badge key="sev" tone={a.severity === "critical" ? "bad" : a.severity === "warning" ? "warn" : "info"}>{human(a.severity)}</Badge>,
                human(a.category),
                <div key="msg" className="max-w-md"><p className="font-medium">{a.title}</p><p className="text-xs text-slate-600">{a.message}</p></div>,
                <code key="corr" className="text-xs">{a.correlationId ?? "—"}</code>,
                <Status key="st" value={a.status} />,
                canOperate ? (
                  <div key="act" className="flex flex-wrap gap-1">
                    {a.status === "open" && <ActionButton small label="Acknowledge" endpoint={`alerts/${a.id}/acknowledge`} />}
                    {a.status !== "resolved" && <ActionButton small variant="primary" label="Resolve" endpoint={`alerts/${a.id}/resolve`} />}
                  </div>
                ) : "—",
              ])}
            />
          ) : (
            <Empty title="No operational alerts" />
          )}
        </Card>

        {can(ctx.role, "agent:read") && (
          <Card title="Dead-Letter Recovery Queue" actions={<Link className="link text-sm" href="/app/agents">View agent runs</Link>}>
            {dlq.length ? (
              <Table
                caption="Dead-letter jobs"
                head={["Time", "Type", "Key", "Error", "Attempts", "Correlation ID", "Status", "Actions"]}
                rows={dlq.map((d) => [
                  dateTime(d.createdAt),
                  human(d.jobType),
                  <code key="k" className="text-xs">{d.jobKey}</code>,
                  <div key="e" className="max-w-sm"><Badge tone="bad">{d.errorCode}</Badge><p className="mt-1 text-xs text-slate-600">{d.errorMessage}</p></div>,
                  d.attempts,
                  <code key="c" className="text-xs">{d.correlationId ?? "—"}</code>,
                  <Status key="st" value={d.status} />,
                  canOperate && d.status === "pending" ? (
                    <div key="act" className="flex flex-wrap gap-1">
                      <ActionButton small variant="primary" label="Replay" endpoint={`dead-letters/${d.id}/replay`} confirm="Re-enqueue this failed job with idempotency safeguards?" />
                      <ActionButton small label="Dismiss" endpoint={`dead-letters/${d.id}/dismiss`} reason confirm="Dismiss this job from the recovery queue?" />
                    </div>
                  ) : "—",
                ])}
              />
            ) : (
              <Empty title="Dead-letter queue is empty" />
            )}
          </Card>
        )}
      </div>
    </>
  );
}
