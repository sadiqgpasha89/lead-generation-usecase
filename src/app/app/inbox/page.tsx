import Link from "next/link";
import { ActionButton } from "@/components/client";
import { Badge, Card, dateTime, Empty, Filters, human, PageHeader, Select, Status, Table } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { listInboxThreads } from "@/modules/inbox/service";

export const metadata = { title: "Engagement Inbox" };

export default async function InboxPage({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const rows = await load(listInboxThreads(ctx, { channel: p.channel, status: p.status }));
  const canReview = can(ctx.role, "reply:review");
  const canSuppress = can(ctx.role, "suppression:write");

  return (
    <>
      <PageHeader
        title="Unified Engagement Inbox"
        description="All inbound email replies, web form inquiries, and qualification chatbot handoffs in one SLA-tracked queue. AI-suggested replies are never sent automatically."
      />
      <Filters action="/app/inbox">
        <Select name="channel" label="Channel" value={p.channel} options={[["email_reply", "Email reply"], ["inbound_form", "Inbound form"], ["web_chat", "Web chat"]]} />
        <Select name="status" label="Status" value={p.status} options={[["open", "Open"], ["in_progress", "In progress"], ["escalated", "Escalated"], ["resolved", "Resolved"]]} />
      </Filters>
      <Card>
        {rows.length ? (
          <Table
            caption="Engagement inbox"
            head={["Channel", "Account / Contact", "Subject & Preview", "Category", "Priority / SLA", "Status", "Actions"]}
            rows={rows.map((r) => [
              <Badge key="ch" tone="info">{human(r.thread.channel)}</Badge>,
              <div key="ac">
                {r.thread.accountId ? <Link className="link font-medium" href={`/app/accounts/${r.thread.accountId}`}>{r.accountName ?? "Account"}</Link> : <span>{r.accountName ?? "—"}</span>}
                <p className="text-xs text-slate-600">{r.contactName ?? "Unlinked contact"}</p>
              </div>,
              <div key="sub" className="max-w-md">
                <p className="font-medium">{r.thread.subject}</p>
                <p className="text-xs text-slate-600">{r.thread.preview}</p>
                {r.thread.suggestedReply && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer font-medium text-indigo-800">View suggested reply draft</summary>
                    <p className="mt-1 whitespace-pre-wrap rounded bg-slate-50 p-2 text-slate-800">{r.thread.suggestedReply}</p>
                  </details>
                )}
              </div>,
              <Status key="cat" value={r.thread.category} />,
              <div key="pr">
                <Badge tone={r.thread.priority === "urgent" ? "bad" : r.thread.priority === "high" ? "warn" : "neutral"}>{human(r.thread.priority)}</Badge>
                <p className="mt-1 text-xs text-slate-600">SLA {dateTime(r.thread.slaDueAt)}</p>
              </div>,
              <Status key="st" value={r.thread.status} />,
              <div key="act" className="flex flex-wrap gap-1">
                {canReview && <ActionButton small label="Draft reply" endpoint={`inbox/${r.thread.id}/suggest`} success="Draft saved." />}
                {canReview && r.thread.status !== "resolved" && <ActionButton small variant="primary" label="Resolve" endpoint={`inbox/${r.thread.id}/update`} body={{ status: "resolved" }} />}
                {canSuppress && r.thread.contactId && <ActionButton small variant="danger" label="Suppress" endpoint={`inbox/${r.thread.id}/suppress`} reason confirm="Suppress this contact from all future outreach?" />}
              </div>,
            ])}
          />
        ) : <Empty title="Inbox is clear" />}
      </Card>
    </>
  );
}
