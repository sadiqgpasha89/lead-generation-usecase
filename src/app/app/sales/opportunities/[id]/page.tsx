import Link from "next/link";
import { ActionButton, ApiForm } from "@/components/client";
import { options } from "@/components/domain";
import { Badge, Card, dateTime, Empty, Facts, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { getOpportunity, TRANSITIONS } from "@/modules/sales/service";

export default async function Opportunity({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getOpportunity(ctx, id));
  const o = d.opportunity;
  const write = can(ctx.role, "sales:write");
  const next = TRANSITIONS[o.stage];
  return (
    <>
      <PageHeader title={o.name} crumbs={[["Sales Pipeline", "/app/sales/pipeline"]]} description={<span className="flex flex-wrap gap-2"><Status value={o.stage} />{o.externalCrmId && <Badge tone="info">CRM: {o.externalCrmId}</Badge>}</span>}>
        {write && next.length > 0 && <ApiForm key={o.stage} primary trigger="Move stage" endpoint={`opportunities/${id}/stage`} fields={[{ name: "stage", label: "Next stage", type: "select", required: true, options: options(next) }, { name: "reason", label: "Reason (accept or reject)", required: true }]} />}
        {write && <ApiForm trigger="Set value" endpoint={`opportunities/${id}/value`} fields={[{ name: "estimatedValue", label: "Estimated value", type: "number", required: true, value: o.estimatedValue ?? undefined }, { name: "currency", label: "Currency (ISO code)", required: true, value: o.currency ?? "INR" }]} />}
        {write && <ActionButton label="Sync to CRM" endpoint={`opportunities/${id}/crm-sync`} success="Synced to CRM." />}
        {write && <ApiForm trigger="Schedule meeting" endpoint="meetings" extra={{ opportunityId: id }} success="Recorded. No calendar invitation is sent." fields={[{ name: "title", label: "Title", required: true }, { name: "startsAt", label: "Starts (your local time)", type: "datetime", required: true }, { name: "durationMinutes", label: "Minutes", type: "number", value: 30 }, { name: "timezone", label: "Attendee time zone", type: "select", required: true, options: [["Asia/Kolkata", "India"], ["Asia/Dubai", "Dubai"], ["Asia/Riyadh", "Riyadh"], ["Europe/London", "London"]], value: "Asia/Kolkata" }]} />}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Opportunity">
          <Facts items={[["Account", <Link key="a" className="link" href={`/app/accounts/${o.accountId}`}>{d.accountName}</Link>], ["Contact", o.primaryContactId ? <Link key="c" className="link" href={`/app/contacts/${o.primaryContactId}`}>{d.contactName}</Link> : "None"], ["Service", d.serviceName], ["Source campaign", d.campaignName ?? "—"], ["Owner", d.owner ?? "Unassigned"], ["Value", o.estimatedValue !== null ? `${o.currency} ${o.estimatedValue.toLocaleString("en-IN")}` : "Not entered"], ["Accepted", dateTime(o.acceptedAt)], ["Loss reason", o.lossReason ?? "—"]]} />
        </Card>
        <Card title="Sales brief">
          {o.brief ? (
            <div className="space-y-2 text-sm">
              <p>{o.brief.summary}</p>
              <h3 className="font-semibold">Discovery questions</h3><ul className="list-disc pl-5">{o.brief.discoveryQuestions.map((q) => <li key={q}>{q}</li>)}</ul>
              <p><strong>Relevance:</strong> {o.brief.serviceRelevance}</p>
              <p><strong>Unknown:</strong> {o.brief.unknowns.join(", ")}</p>
              <p><strong>Next action:</strong> {o.brief.nextAction}</p>
              {d.evidence.length > 0 && <><h3 className="font-semibold">Evidence</h3><ul className="list-disc pl-5">{d.evidence.map((e) => <li key={e.id}><Link className="link" href={`/app/signals/${e.signalId}`}>{e.sourceName}</Link>: {e.shortSummary}</li>)}</ul></>}
              <p className="text-xs text-slate-600">AI-assisted summary. Verify before use. It never commits price, dates or terms.</p>
            </div>
          ) : <Empty title="No brief" />}
        </Card>
        <Card title="Meetings"><Table caption="Meetings" head={["Title", "Starts", "Time zone", "Status"]} rows={d.meetings.map((m) => [m.title, dateTime(m.startsAt, m.timezone), m.timezone, <Status key="s" value={m.status} />])} /></Card>
        <Card title="Tasks & Reminders" actions={write ? <ApiForm small trigger="Add task" endpoint={`opportunities/${id}/tasks`} fields={[{ name: "title", label: "Task", required: true }]} /> : undefined}>
          {d.tasks.length ? (
            <Table caption="Tasks" head={["Task", "Status", ""]} rows={d.tasks.map((t) => [t.task.title, <Status key="s" value={t.task.status} />, write && t.task.status === "open" ? <ActionButton key="c" small label="Complete" endpoint={`tasks/${t.task.id}/complete`} /> : ""])} />
          ) : <Empty title="No open tasks" />}
        </Card>
        <Card title="Sales Notes" actions={write ? <ApiForm small trigger="Add note" endpoint={`opportunities/${id}/notes`} fields={[{ name: "body", label: "Note", type: "textarea", required: true }]} /> : undefined}>
          {d.notes.length ? <ul className="space-y-2 text-sm">{d.notes.map((n) => <li key={n.note.id} className="border-b border-slate-100 pb-2 last:border-0"><p>{n.note.body}</p><p className="text-xs text-slate-500">{n.author ?? "User"} · {dateTime(n.note.createdAt)}</p></li>)}</ul> : <Empty title="No notes yet" />}
        </Card>
        <Card title="Stage History">
          {d.stageHistory.length ? <Table caption="Stage history" head={["When", "From", "To", "Reason", "By"]} rows={d.stageHistory.map((h) => [dateTime(h.entry.createdAt), h.entry.fromStage ?? "—", <Status key="t" value={h.entry.toStage} />, h.entry.reason, h.actor ?? "User"])} /> : <Empty title="No stage transitions yet" />}
        </Card>
        <Card title="Outreach history"><Table caption="History" head={["Step", "Subject", "State", "Sent"]} rows={d.history.map((h) => [h.stepNumber, h.subject ?? "Not sent", <Status key="s" value={h.status} />, dateTime(h.sentAt)])} /></Card>
        <Card title="Replies" className="lg:col-span-2"><Table caption="Replies" head={["Received", "Category", "Reply"]} rows={d.replies.map((r) => [dateTime(r.receivedAt), <Status key="s" value={r.category} />, r.bodyText ?? "—"])} /></Card>
      </div>
    </>
  );
}
