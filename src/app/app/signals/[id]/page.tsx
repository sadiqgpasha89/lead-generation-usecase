import Link from "next/link";
import { ActionButton } from "@/components/client";
import { Badge, Card, date, dateTime, Facts, human, PageHeader, percent, SourceLink, Status, Table } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { getSignal } from "@/modules/signals/service";

export default async function Signal({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getSignal(ctx, id));
  const s = d.signal;
  return (
    <>
      <PageHeader title={s.title} crumbs={[["Signals", "/app/signals"]]} description={<Status value={s.status} />}>
        {can(ctx.role, "signal:review") && (["accepted", "rejected", "dismissed", "disputed"] as const).filter((x) => x !== s.status).map((decision) => (
          <ActionButton key={decision} variant={decision === "accepted" ? "primary" : "default"} label={{ accepted: "Accept", rejected: "Reject", dismissed: "Dismiss", disputed: "Dispute" }[decision]} endpoint={`signals/${id}/review`} body={{ decision }} reason />
        ))}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="What was observed">
          <p className="mb-3 text-sm">{s.neutralSummary}</p>
          <Facts items={[["Account", <Link key="a" className="link" href={`/app/accounts/${s.accountId}`}>{d.accountName}</Link>], ["Category", human(s.signalType)], ["Event date", date(s.eventDate)], ["Detected", date(s.detectedAt)], ["Expires", date(s.expiresAt)], ["Confidence", percent(s.confidence)], ["Strength", percent(s.strength)], ["Relevant services", d.services.join(", ") || "None"], ["Review reason", s.reviewReason ?? "—"]]} />
        </Card>
        <Card title="Opportunity hypothesis">
          <Badge tone="warn">Hypothesis, not verified</Badge>
          <p className="mt-2 text-sm italic">{s.opportunityHypothesis ?? "No hypothesis recorded."}</p>
        </Card>
        <Card title="Evidence" className="lg:col-span-2">
          <Table caption="Evidence" head={["Source", "Summary", "Published", "Retrieved", "Confidence"]} rows={d.evidence.map((e) => [<SourceLink key="l" url={e.sourceUrl} name={e.sourceName} />, e.shortSummary, date(e.publishedAt), dateTime(e.retrievedAt), percent(e.confidence)])} />
        </Card>
        <Card title="Review history" className="lg:col-span-2"><Table caption="History" empty="No review actions yet." head={["When", "Who", "Action", "Reason"]} rows={d.history.map((h) => [dateTime(h.at), h.actor ?? "System", h.action, h.reason ?? "—"])} /></Card>
      </div>
    </>
  );
}
