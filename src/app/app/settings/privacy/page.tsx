import { ApiForm } from "@/components/client";
import { AccessDownload } from "@/components/privacy-actions";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, date, dateTime, Empty, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { DEADLINE_DAYS, listRequests } from "@/modules/privacy/service";

export const metadata = { title: "Privacy requests" };

export default async function PrivacyRequests() {
  const { ctx } = await pageSession();
  const rows = await load(listRequests(ctx));
  return (
    <>
      <PageHeader title="Privacy requests" description={`Track requests from people to see or erase what is held about them. Each has a ${DEADLINE_DAYS}-day due date. The address is stored only as a hash and a masked form.`}>
        <ApiForm primary trigger="Log a request" endpoint="privacy/requests" success="Request logged." fields={[
          { name: "kind", label: "Request", type: "select", required: true, options: [["access", "Access (send them a copy)"], ["erasure", "Erasure"]] },
          { name: "email", label: "Email address of the person", type: "email", required: true },
          { name: "receivedAt", label: "Date received (if earlier than today)", type: "date" },
          { name: "note", label: "Note (for example how identity was confirmed)" },
        ]} />
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Requests">
          {rows.length ? (
            <Table caption="Privacy requests" head={["Person", "Request", "Received", "Due", "Status", "Result", ""]} rows={rows.map((r) => [
              r.subjectMask, r.kind === "access" ? "Access" : "Erasure", dateTime(r.receivedAt),
              r.status === "open" ? <span key="d">{date(r.dueAt)} {r.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone={r.daysLeft! <= 7 ? "warn" : "neutral"}>{r.daysLeft} days</Badge>}</span> : date(r.dueAt),
              <Badge key="s" tone={r.status === "open" ? "info" : r.status === "completed" ? "good" : "neutral"}>{r.status}</Badge>,
              r.outcome ? <span key="o" className="text-xs">{Object.entries(r.outcome).map(([k, v]) => `${k}: ${String(v)}`).join(" · ")}</span> : r.note ?? "—",
              r.status === "open" ? <span key="a" className="flex flex-wrap gap-1">
                {r.kind === "access" ? <AccessDownload requestId={r.id} /> : <ApiForm small trigger="Erase" submit="Erase now" endpoint={`privacy/requests/${r.id}/erase`} success="Personal data erased." fields={[{ name: "reason", label: "Reason (for example, request verified by email reply)", required: true }]} />}
                <ApiForm small trigger="Reject" endpoint={`privacy/requests/${r.id}/reject`} fields={[{ name: "reason", label: "Why (for example, identity could not be confirmed)", required: true }]} />
              </span> : null,
            ])} />
          ) : <Empty title="No requests logged">When someone asks to see or erase their data, log it here so the deadline is tracked.</Empty>}
        </Card>
        <Card title="What erasure covers">
          <p className="text-sm text-slate-600">Matched by exact business email: contact records (name, email, title and sources removed, queued messages stopped, message bodies and reply text cleared), website form submissions (name and email replaced), chat sessions (deleted with their messages) and inbox threads (subject and preview cleared). A hashed suppression is added so the person cannot be imported and contacted again. It is refused while a legal hold is in force. It does not reach copies held by email or data providers, HubSpot, backups, or the audit log (which keeps identifiers, not message content).</p>
        </Card>
      </div>
    </>
  );
}
