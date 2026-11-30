import Link from "next/link";
import { CampaignForm } from "@/components/campaign-form";
import { ActionButton } from "@/components/client";
import { country } from "@/components/domain";
import { Badge, Card, dateTime, Facts, human, PageHeader, Score, Status, Table } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { campaignOptions, getCampaign } from "@/modules/campaigns/service";
import { can } from "@/modules/governance/permissions";

export default async function Campaign({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getCampaign(ctx, id));
  const c = d.campaign;
  const config = c.channelConfig;
  const included = d.audience.filter((a) => a.included);
  const editable = can(ctx.role, "campaign:write") && !["completed", "cancelled"].includes(c.status);
  const options = editable ? await load(campaignOptions(ctx)) : null;
  const pending = d.approvals.find((a) => a.approval.status === "pending");
  const pii = can(ctx.role, "contact:read_pii");
  return (
    <>
      <PageHeader title={c.name} crumbs={[["Campaigns", "/app/campaigns"]]} description={<span className="flex flex-wrap gap-2"><Status value={c.status} /><Badge tone={d.approvalCurrent ? "good" : "warn"}>{d.approvalCurrent ? "Approval current" : "No current approval"}</Badge></span>}>
        {c.status === "draft" && can(ctx.role, "campaign:submit") && <ActionButton variant="primary" label="Submit for approval" endpoint={`campaigns/${id}/submit`} confirm={`Freezes this version and requests approval for about ${included.length} eligible recipients.`} />}
        {pending && <Link className="btn" href="/app/approvals">Review approval request</Link>}
        {c.status === "approved" && can(ctx.role, "campaign:activate") && <ActionButton variant="primary" label="Activate" endpoint={`campaigns/${id}/activate`} confirm="Queues the approved sequence. Every message is re-checked immediately before sending." />}
        {c.status === "active" && can(ctx.role, "campaign:pause") && <ActionButton label="Pause" endpoint={`campaigns/${id}/pause`} reason confirm="Stops future sends. A message already handed to the provider cannot be recalled." />}
        {c.status === "paused" && can(ctx.role, "campaign:activate") && <ActionButton variant="primary" label="Resume" endpoint={`campaigns/${id}/resume`} reason />}
        {!["completed", "cancelled"].includes(c.status) && can(ctx.role, "campaign:pause") && <ActionButton variant="danger" label="Cancel campaign" endpoint={`campaigns/${id}/cancel`} reason confirm="Permanently cancels this campaign and withdraws queued messages." />}
        <Link className="btn" href={`/app/outreach/${id}`}>Outreach activity</Link>
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Plan">
          <p className="mb-3 text-sm">{c.objective}</p>
          <Facts items={[["Service", d.serviceName], ["ICP", `${d.icp.name} (v${d.icp.version})`], ["Markets", config.markets.map(country).join(", ")], ["Minimum score", c.audienceDefinition.minScore], ["Sender", `${d.settings.senderName} <${d.settings.senderEmail}>`], ["Send window", `${config.sendWindowStartHour}:00 to ${config.sendWindowEndHour}:00 ${c.timezone}${config.businessDaysOnly ? ", business days" : ", every day"}`], ["Caps", `${config.dailyCap}/day campaign · ${d.settings.dailySendCap}/day organization · ${d.settings.contactFrequencyCapPerWeek}/week per contact`], ["Budget", c.budgetLimit ? `${c.currency ?? ""} ${c.budgetLimit}` : "Not set"]]} />
          {d.settings.demo && d.settings.secondsPerSequenceDay && <p className="mt-2 text-xs text-amber-900">Demo timing: one sequence day lasts {d.settings.secondsPerSequenceDay} seconds.</p>}
        </Card>
        <Card title="Delivery">
          <Table caption="Message states" empty="Nothing queued yet." head={["State", "Messages"]} rows={d.statusCounts.map((s) => [<Status key="s" value={s.status} />, s.n])} />
        </Card>
        <Card title="Sequence content" className="lg:col-span-2">
          <div className="grid gap-3 md:grid-cols-2">{d.material.steps.map((s) => (
            <article key={s.stepNumber} className="rounded-md border border-slate-200 p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-semibold">Step {s.stepNumber}{s.stepNumber > 1 ? ` · ${s.delayDays} day(s) later` : ""} <Badge tone={s.approved ? "good" : "warn"}>{s.approved ? "Content approved" : "Content not approved"}</Badge></p>
              <p className="mt-2 font-medium">{s.subject}</p>
              <p className="mt-1 whitespace-pre-wrap text-slate-700">{s.body}</p>
              <Link className="link mt-2 inline-block" href={`/app/content/${s.contentAssetId}`}>Open in Content Studio</Link>
            </article>
          ))}</div>
        </Card>
        <Card title={`Audience estimate: ${included.length} eligible, ${d.audience.length - included.length} excluded`} className="lg:col-span-2">
          <Table caption="Audience" empty="No account meets the minimum score." head={["Contact", "Account", "Market", "Score", "Eligibility", "Why excluded"]} rows={d.audience.map((a) => [
            <Link key="c" className="link" href={`/app/contacts/${a.contactId}`}>{pii ? a.contactName : "Restricted"}</Link>, a.accountName, country(a.countryCode), <Score key="s" score={a.score} />, <Status key="e" value={a.included ? "included" : "excluded"} />, a.reasons.map((r) => r.message).join(" ") || "—",
          ])} />
        </Card>
        <Card title="Approval history" className="lg:col-span-2">
          <Table caption="Approvals" empty="Not yet submitted." head={["Requested", "Version", "Decision", "By", "When", "Reason", "Version hash"]} rows={d.approvals.map((a) => [dateTime(a.approval.createdAt), `v${a.approval.riskSummary.campaignVersion}`, <Status key="s" value={a.approval.status} />, a.approver ?? "—", dateTime(a.approval.decidedAt), a.approval.decisionReason ?? "—", <code key="h" className="text-xs">{a.approval.objectVersionHash.slice(0, 12)}</code>])} />
        </Card>
        {options && (
          <details className="lg:col-span-2"><summary className="btn cursor-pointer">Edit campaign ({human(c.status)})</summary>
            <div className="mt-3"><CampaignForm id={id} options={options} initial={{ name: c.name, objective: c.objective, serviceOfferingId: c.serviceOfferingId, icpVersionId: c.icpVersionId, markets: config.markets, minScore: c.audienceDefinition.minScore, personas: c.audienceDefinition.personas, dailyCap: config.dailyCap, sendWindowStartHour: config.sendWindowStartHour, sendWindowEndHour: config.sendWindowEndHour, businessDaysOnly: config.businessDaysOnly, steps: config.steps.map((s) => ({ contentAssetId: s.contentAssetId, delayDays: s.delayDays })), budgetLimit: c.budgetLimit ?? undefined, currency: c.currency ?? undefined }} /></div>
          </details>
        )}
      </div>
    </>
  );
}
