import { ActionButton, ApiForm } from "@/components/client";
import { Badge, Card, dateTime, Empty, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { getContent } from "@/modules/content/service";
import { can } from "@/modules/governance/permissions";

export default async function ContentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getContent(ctx, id));
  const r = d.revision;
  const used = d.approvedClaims.filter((c) => r.claimIds.includes(c.id));
  return (
    <>
      <PageHeader title={d.asset.title} crumbs={[["Content Studio", "/app/content"]]} description={<span className="flex flex-wrap gap-2">{d.serviceName} · v{d.asset.currentVersion} <Status value={d.asset.status} /></span>}>
        {can(ctx.role, "content:write") && <ApiForm key={r.id} trigger="Edit (new revision)" endpoint={`content/${id}`} fields={[
          { name: "subject", label: "Subject", required: true, value: r.subject }, { name: "body", label: "Body", type: "textarea", required: true, value: r.body, help: "Placeholders: {{first_name}}, {{company}}, {{sender_name}}. Saving voids approvals that use this content." },
          { name: "claimIds", label: "Approved claims used", type: "multi", options: d.approvedClaims.map((c) => [c.id, c.text]), value: r.claimIds },
        ]} />}
        {can(ctx.role, "content:approve") && d.asset.status !== "approved" && <ActionButton variant="primary" label="Approve revision" endpoint={`content/${id}/approve`} reason="optional" confirm="Approves this exact revision. Blocking QA flags cannot be overridden." />}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Draft" className="lg:col-span-2"><p className="text-sm font-semibold">{r.subject}</p><p className="mt-2 whitespace-pre-wrap text-sm">{r.body}</p><p className="mt-3 text-xs text-slate-600">The sender identification and unsubscribe footer are added automatically at send time.</p></Card>
        <div className="space-y-4">
          <Card title="Quality checks" actions={<Status value={r.qaResult.verdict} />}>
            {r.qaResult.flags.length ? <ul className="space-y-1.5 text-sm">{r.qaResult.flags.map((f, i) => <li key={i}><Badge tone={f.severity === "block" ? "bad" : "warn"}>{f.severity === "block" ? "Blocking" : "Review"}</Badge> {f.message}</li>)}</ul> : <p className="text-sm">No flags.</p>}
          </Card>
          <Card title="Claims and sources">{used.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{used.map((c) => <li key={c.id}>{c.text} <span className="text-xs text-slate-600">(approved claim, {d.serviceName})</span></li>)}</ul> : <Empty title="No approved claim referenced" />}</Card>
        </div>
        <Card title="Revision history" className="lg:col-span-3"><Table caption="Revisions" head={["Version", "Subject", "QA", "Created", "Approved by", "Prompt"]} rows={d.revisions.map((x) => [`v${x.version}`, x.subject, <Status key="q" value={x.qaResult.verdict} />, `${dateTime(x.createdAt)} · ${d.names[x.createdBy ?? ""] ?? "—"}`, x.approvedAt ? `${d.names[x.approvedBy ?? ""] ?? "—"}, ${dateTime(x.approvedAt)}` : "—", x.promptVersion ?? "Human edit"])} /></Card>
      </div>
    </>
  );
}
