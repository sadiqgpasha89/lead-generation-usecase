import Link from "next/link";
import { ScoreBreakdown } from "@/components/domain";
import { Card, date, dateTime, Empty, PageHeader, Score, Status, Table, percent } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { getAccount } from "@/modules/accounts/service";
import { can } from "@/modules/governance/permissions";

/** A lead is the prioritised view of one account; the id is the account id. */
export default async function Lead({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getAccount(ctx, id));
  const s = d.latestScore;
  return (
    <>
      <PageHeader title={`Lead: ${d.account.legalName}`} crumbs={[["Leads", "/app/leads"]]} description={<Score score={s?.totalScore ?? null} label={s?.label} />}>
        <Link className="btn" href={`/app/accounts/${id}`}>Full account record</Link>
      </PageHeader>
      <div className="space-y-4">
        <Card title="Why this score">{s ? <ScoreBreakdown dimensions={s.dimensions} explanation={s.explanation} confidence={s.confidence} version={s.scoreVersion} calculatedAt={dateTime(s.createdAt)} /> : <Empty title="Not scored" />}</Card>
        <Card title="Contacts to consider"><Table caption="Contacts" head={["Name", "Role", "Verification", "Confidence"]} rows={d.contacts.map((c) => [<Link key="l" className="link" href={`/app/contacts/${c.id}`}>{can(ctx.role, "contact:read_pii") ? c.name : "Restricted"}</Link>, c.jobTitle ?? "Unknown", <Status key="s" value={c.verification} />, percent(c.confidence)])} /></Card>
        <Card title="Signals"><Table caption="Signals" head={["Signal", "Event date", "Review"]} rows={d.signals.map((x) => [<Link key="l" className="link" href={`/app/signals/${x.id}`}>{x.title}</Link>, date(x.eventDate), <Status key="s" value={x.status} />])} /></Card>
      </div>
    </>
  );
}
