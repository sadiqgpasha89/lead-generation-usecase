import Link from "next/link";
import { country, signalOptions } from "@/components/domain";
import { SavedViews } from "@/components/saved-views";
import { Badge, Card, Filters, human, PageHeader, Pager, percent, Score, Select, Table } from "@/components/ui";
import { stageEnum } from "@/db/schema";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listServices } from "@/modules/catalogue/service";
import { listLeads } from "@/modules/scoring/service";

export const metadata = { title: "Leads" };

export default async function Leads({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const page = Math.max(1, Number(p.page) || 1);
  const services = await load(listServices(ctx));
  const rows = await load(listLeads(ctx, { service: p.service, minScore: p.minScore ? Number(p.minScore) : undefined, country: p.country, signal: p.signal, stage: p.stage, owner: p.owner, eligibility: p.eligibility === "ready" || p.eligibility === "blocked" ? p.eligibility : undefined }));
  const visible = rows.slice((page - 1) * 25, page * 25);
  const owners = [...new Map(rows.filter((r) => r.ownerId).map((r) => [r.ownerId!, r.owner!])).entries()];
  return (
    <>
      <PageHeader title="Lead workbench" description="Accounts prioritised by deterministic score. A high score never overrides eligibility, suppression or approval." />
      <Filters action="/app/leads">
        <Select name="service" label="Service" value={p.service} options={services.map((s) => [s.id, s.name])} />
        <Select name="minScore" label="Minimum score" value={p.minScore} options={[["40", "40+"], ["60", "60+"], ["80", "80+"]]} />
        <Select name="signal" label="Accepted signal" value={p.signal} options={signalOptions} />
        <Select name="country" label="Region" value={p.country} options={[["IN", "India"], ["AE", "United Arab Emirates"], ["SA", "Saudi Arabia"]]} />
        <Select name="owner" label="Owner" value={p.owner} options={owners} />
        <Select name="stage" label="Pipeline stage" value={p.stage} options={stageEnum.enumValues.map((s) => [s, human(s)])} />
        <Select name="eligibility" label="Contact eligibility" value={p.eligibility} options={[["ready", "Eligible contact"], ["blocked", "No eligible contact"]]} />
      </Filters>
      <SavedViews ctx={ctx} page="leads" path="/app/leads" params={p} />
      <Card>
        <Table caption="Leads" head={["Account", "Service", "Score", "Confidence", "Best contact", "Eligibility", "Signals", "Stage"]} rows={visible.map((r) => [
          <span key="a"><Link className="link" href={`/app/leads/${r.accountId}`}>{r.account}</Link><span className="block text-xs text-slate-600">{country(r.country)}</span></span>, r.service, <Score key="s" score={r.score} label={r.label} />, percent(r.confidence),
          r.contactId ? <span key="c"><Link className="link" href={`/app/contacts/${r.contactId}`}>{r.contact}</Link><span className="block text-xs text-slate-600">{r.jobTitle}</span></span> : "None",
          <Badge key="e" tone={r.ready ? "good" : "warn"}>{r.ready ? "Eligible" : "Not eligible"}</Badge>, r.signals, r.stage ? human(r.stage) : "—",
        ])} />
        <Pager base="/app/leads" params={p} page={page} hasMore={rows.length > page * 25} />
      </Card>
    </>
  );
}
