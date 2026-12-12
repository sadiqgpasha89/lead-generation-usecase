import Link from "next/link";
import { ActionButton } from "@/components/client";
import { Badge, Card, date, dateTime, Empty, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listApprovals } from "@/modules/campaigns/service";
import { listWorkflowApprovals } from "@/modules/workflows/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Approvals" };

export default async function Approvals() {
  const { ctx } = await pageSession();
  const rows = await load(listApprovals(ctx));
  const wf = await load(listWorkflowApprovals(ctx));
  const wfPending = wf.filter((r) => r.status === "pending");
  const wfApprover = can(ctx.role, "workflow:manage");
  const pending = rows.filter((r) => r.approval.status === "pending");
  const approver = can(ctx.role, "campaign:approve");
  const pii = can(ctx.role, "contact:read_pii");
  return (
    <>
      <PageHeader title="Approvals" description="Each decision is bound to an immutable version hash. Any material change voids it. Requesters cannot approve their own work." />
      <div className="space-y-4">
        {!pending.length && !wfPending.length && <Empty title="Nothing awaiting approval" />}
        {wfPending.map((r) => (
          <Card key={r.id} title={`Workflow action: ${r.workflowName}`} actions={wfApprover ? <>
            <ActionButton variant="primary" label="Approve" endpoint={`approvals/${r.id}/decision`} body={{ decision: "approved" }} reason confirm="Lets this one run change this account as described. The approval only holds while the account stays in its current state." />
            <ActionButton variant="danger" label="Reject" endpoint={`approvals/${r.id}/decision`} body={{ decision: "rejected" }} reason />
          </> : <Badge tone="warn">Approver permission required</Badge>}>
            <p className="text-sm">Account <Link className="link" href={`/app/accounts/${r.accountId}`}>{r.accountName}</Link> (currently {r.accountStatus.replace("_", " ")}) · requested {dateTime(r.createdAt)} · expires {date(r.expiresAt)}</p>
            <ul className="my-2 list-disc pl-5 text-sm">{(r.flags ?? []).map((f) => <li key={f}>{f}</li>)}</ul>
            <Link className="link text-sm" href={`/app/workflows/${r.workflowId}`}>Open workflow</Link>
          </Card>
        ))}
        {pending.map((r) => (
          <Card key={r.approval.id} title={r.campaignName} actions={approver && r.approval.requestedBy !== ctx.userId ? <>
            <ActionButton variant="primary" label="Approve" endpoint={`approvals/${r.approval.id}/decision`} body={{ decision: "approved" }} reason confirm="Approves exactly this content, audience, sender, schedule and limits." />
            <ActionButton label="Request changes" endpoint={`approvals/${r.approval.id}/decision`} body={{ decision: "changes_requested" }} reason />
            <ActionButton variant="danger" label="Reject" endpoint={`approvals/${r.approval.id}/decision`} body={{ decision: "rejected" }} reason />
          </> : <Badge tone="warn">{r.approval.requestedBy === ctx.userId ? "Another approver must decide" : "Approver permission required"}</Badge>}>
            <p className="text-sm">Requested by {r.requester ?? "unknown"} on {dateTime(r.approval.createdAt)} · expires {date(r.approval.expiresAt)} · version {r.approval.riskSummary.campaignVersion} · <code className="text-xs">{r.approval.objectVersionHash.slice(0, 16)}</code></p>
            <p className="my-2 flex flex-wrap gap-2"><Badge tone="info">{r.approval.riskSummary.audienceSize} eligible recipients</Badge><Badge>{r.approval.riskSummary.excluded} excluded</Badge>{r.approval.riskSummary.flags.map((f) => <Badge key={f} tone="warn">{f}</Badge>)}</p>
            <div className="grid gap-3 md:grid-cols-2">{r.preview.map((s) => <article key={s.stepNumber} className="rounded-md border border-slate-200 p-3 text-sm"><p className="font-semibold">Step {s.stepNumber}: {s.subject}</p><p className="mt-1 whitespace-pre-wrap text-slate-700">{s.body}</p></article>)}</div>
            <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">Recipients and eligibility ({r.recipients.length})</summary>
              <Table caption="Recipients" head={["Contact", "Account", "Eligibility", "Reason codes"]} rows={r.recipients.map((x) => [pii ? x.name : "Restricted", x.account, <Status key="s" value={x.status} />, x.reason ?? "—"])} />
            </details>
            <Link className="link mt-2 inline-block text-sm" href={`/app/campaigns/${r.campaignId}`}>Open campaign</Link>
          </Card>
        ))}
        {wf.some((r) => r.status !== "pending") && <Card title="Workflow actions: decided and expired">
          <Table caption="Workflow action history" head={["Workflow", "Account", "Decision", "Decided", "Reason"]} rows={wf.filter((r) => r.status !== "pending").map((r) => [<Link key="w" className="link" href={`/app/workflows/${r.workflowId}`}>{r.workflowName}</Link>, r.accountName, <Status key="s" value={r.status} />, dateTime(r.decidedAt), r.decisionReason ?? "—"])} />
        </Card>}
        <Card title="Decided and expired">
          <Table caption="History" head={["Campaign", "Decision", "Requested by", "Decided", "Reason"]} rows={rows.filter((r) => r.approval.status !== "pending").map((r) => [<Link key="l" className="link" href={`/app/campaigns/${r.campaignId}`}>{r.campaignName}</Link>, <Status key="s" value={r.approval.status} />, r.requester ?? "—", dateTime(r.approval.decidedAt), r.approval.decisionReason ?? "—"])} />
        </Card>
      </div>
    </>
  );
}
