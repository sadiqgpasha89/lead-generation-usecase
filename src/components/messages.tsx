import Link from "next/link";
import type { listMessages } from "@/modules/outreach/service";
import type { listReplies } from "@/modules/replies/service";
import { REPLY_CATEGORIES } from "@/modules/agents/definitions";
import { ActionButton, ApiForm } from "./client";
import { options } from "./domain";
import { Badge, dateTime, human, percent, Status, Table } from "./ui";

type Perms = { simulate: boolean; retry: boolean; review: boolean };

export function MessageTable({ rows, perms }: { rows: Awaited<ReturnType<typeof listMessages>>; perms: Perms }) {
  return (
    <Table caption="Messages" empty="No messages yet." head={["Contact", "Campaign", "Step", "State", "Scheduled / sent", "Note", "Actions"]} rows={rows.map(({ message: m, contactName, accountName, campaignName }) => [
      <span key="c"><Link className="link" href={`/app/contacts/${m.contactId}`}>{contactName}</Link><span className="block text-xs text-slate-600">{accountName}</span></span>,
      <Link key="p" className="link" href={`/app/outreach/${m.campaignId}`}>{campaignName}</Link>, m.stepNumber, <Status key="s" value={m.status} />, dateTime(m.sentAt ?? m.scheduledAt), m.failureSafeMessage ?? "—",
      <span key="a" className="flex flex-wrap gap-1">
        {m.renderedBody && perms.review && <details className="text-xs"><summary className="cursor-pointer font-medium">View email</summary><div className="mt-1 w-80 whitespace-pre-wrap break-words rounded border border-slate-200 bg-slate-50 p-2"><strong>{m.subject}</strong>{"\n\n"}{m.renderedBody}</div></details>}
        {perms.simulate && m.providerMessageId && ["sent", "delivered"].includes(m.status) && <ApiForm small trigger="Simulate event" submit="Send simulated event" endpoint="demo/simulate" extra={{ messageId: m.id }} fields={[{ name: "type", label: "Provider event", type: "select", required: true, options: [["reply", "Recipient replies"], ["delivered", "Delivered"], ["bounced", "Hard bounce"], ["unsubscribed", "Unsubscribe"], ["complained", "Spam complaint"]], value: "reply" }, { name: "text", label: "Reply text (for replies)", type: "textarea", value: "Thanks, this sounds relevant. Can we schedule a call next week?" }]} />}
        {perms.retry && m.status === "failed" && m.failureCode === "RETRIES_EXHAUSTED" && <ActionButton small label="Retry" endpoint={`outreach/${m.id}/retry`} />}
      </span>,
    ])} />
  );
}

export function ReplyList({ rows, perms }: { rows: Awaited<ReturnType<typeof listReplies>>; perms: Perms }) {
  return (
    <Table caption="Replies" empty="No replies yet." head={["From", "Reply", "Classification", "Next step", "Review"]} rows={rows.map(({ reply: r, contactName, accountName }) => [
      <span key="f">{contactName}<span className="block text-xs text-slate-600">{accountName} · {dateTime(r.receivedAt)}</span></span>,
      <span key="b" className="block max-w-sm whitespace-pre-wrap">{r.bodyText ?? "Content not available"}</span>,
      <span key="c" className="space-y-1"><Badge tone={["unsubscribe", "complaint"].includes(r.category) ? "bad" : "info"}>{human(r.category)}</Badge><span className="block text-xs text-slate-600">{r.classification?.method === "deterministic" ? "Rule" : `Confidence ${percent(r.confidence)}`}</span>{r.classification?.evidenceSpans.map((s) => <q key={s} className="block text-xs">{s}</q>)}</span>,
      r.classification?.nextAction ?? "Awaiting classification",
      <span key="v" className="space-y-1"><Badge tone={r.reviewRequired ? "warn" : "good"}>{r.reviewRequired ? "Needs review" : r.reviewedAt ? "Reviewed" : "Auto-routed"}</Badge>{perms.review && r.reviewRequired && <ApiForm small trigger="Review" endpoint={`replies/${r.id}/review`} fields={[{ name: "category", label: "Correct category", type: "select", required: true, options: options(REPLY_CATEGORIES), value: r.category }]} />}</span>,
    ])} />
  );
}
