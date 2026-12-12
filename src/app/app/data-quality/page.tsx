import Link from "next/link";
import { ActionButton } from "@/components/client";
import { Badge, Card, dateTime, Empty, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { getDataQuality } from "@/modules/quality/service";

export const metadata = { title: "Data Quality" };

function Meter({ items, caption }: { items: { label: string; percent: number; present: number }[]; caption: string }) {
  return (
    <ul aria-label={caption} className="space-y-2">
      {items.map((f) => (
        <li key={f.label} className="grid grid-cols-[minmax(8rem,14rem)_1fr_5rem] items-center gap-2 text-sm">
          <span className="truncate">{f.label}</span>
          <span className="h-3 rounded bg-slate-100" aria-hidden="true"><span className="block h-3 rounded bg-indigo-600" style={{ width: `${f.percent}%` }} /></span>
          <span className="text-right tabular-nums">{f.percent}% <span className="sr-only">({f.present} records)</span></span>
        </li>
      ))}
    </ul>
  );
}

export default async function DataQualityPage() {
  const { ctx } = await pageSession();
  const q = await load(getDataQuality(ctx));
  const run = can(ctx.role, "agent:run");
  const tiles: [string, string][] = [
    ["Overall score", q.overall === null ? "—" : `${q.overall}/100`], ["Account completeness", `${q.accounts.completeness}%`],
    ["Contact completeness", `${q.contacts.completeness}%`], ["Accounts with a usable contact", `${q.coverage.percent}%`],
  ];
  return (
    <>
      <PageHeader title="Data Quality" description="Measured from stored records: completeness, freshness, contact coverage and enrichment provider performance. The score uses a fixed formula." />
      {q.accounts.total === 0 ? <Empty title="No accounts yet">Import accounts or run discovery, then return here to see completeness and coverage.</Empty> : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            {tiles.map(([k, v]) => (
              <div key={k} className="rounded-lg border border-slate-200 p-3"><div className="text-xs text-slate-600">{k}</div><div className="text-2xl font-semibold tabular-nums">{v}</div></div>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={`Accounts (${q.accounts.total})`}><Meter caption="Account field completeness" items={q.accounts.fields} /></Card>
            <Card title={`Contacts (${q.contacts.total})`}>
              <Meter caption="Contact field completeness" items={q.contacts.fields} />
              <p className="mt-3 text-sm text-slate-600">{q.contacts.staleVerification} verified contacts not re-checked in {q.thresholds.staleVerificationDays} days · {q.contacts.invalid} invalid · {q.duplicatesPending} duplicate candidates awaiting review · {q.accounts.neverResearched} accounts never researched.</p>
            </Card>
          </div>
          <Card title="Enrichment providers · last 30 days" actions={<Link className="link text-sm" href="/app/settings/enrichment">Configure waterfall</Link>}>
            <Table caption="Provider performance" empty="No enrichment runs yet." head={["Provider", "Stage", "Calls", "Success", "Errors", "Skipped", "Records", "Accepted", "Cost", "Avg latency"]} rows={q.providers.map((p) => [
              p.providerId, p.stage, p.calls, `${p.successRate}%`, p.errors, p.skipped, p.returned, `${p.accepted} (${p.yieldRate}%)`, `$${p.costUsd.toFixed(2)}`, `${p.avgLatencyMs} ms`,
            ])} />
          </Card>
          <Card title="Accounts needing attention">
            <Table caption="Lowest completeness accounts" empty="Nothing to fix." head={["Account", "Completeness", "Contacts", "Last researched", ""]} rows={q.weakestAccounts.map((w) => [
              <Link key="a" className="link" href={`/app/accounts/${w.id}`}>{w.name}</Link>,
              <Badge key="c" tone={w.completeness >= 80 ? "good" : w.completeness >= 50 ? "warn" : "bad"}>{w.completeness}/100</Badge>,
              w.contactCount, w.lastResearchedAt ? dateTime(w.lastResearchedAt) : "Never",
              run && w.domain ? <ActionButton key="e" small label="Enrich contacts" endpoint={`accounts/${w.id}/enrich`} success="Enrichment started." /> : null,
            ])} />
          </Card>
        </div>
      )}
    </>
  );
}
