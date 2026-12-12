import Link from "next/link";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, Filters, PageHeader, Select, Table } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { CATEGORIES, eventsQuery, listSecurityEvents, recentFailures } from "@/modules/security/events";

export const metadata = { title: "Security events" };

export default async function SecurityEvents({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const q = eventsQuery.safeParse(p).data ?? eventsQuery.parse({});
  const { events, next } = await load(listSecurityEvents(ctx, q));
  const failures = await load(recentFailures(ctx));
  const exportQuery = new URLSearchParams({ days: String(q.days), ...(q.category ? { category: q.category } : {}) });
  return (
    <>
      <PageHeader title="Security events" description="Sign-ins, access changes, policy changes and privacy actions for this organization in one timeline. Sign-in events are kept 180 days; the rest follow the audit log.">
        {can(ctx.role, "export:create") && <a className="btn" href={`/api/v1/security/events/export?${exportQuery}`}>Export CSV</a>}
      </PageHeader>
      <SettingsNav />
      {failures.length > 0 && (
        <p role="status" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Repeated failed sign-ins in the last 24 hours: {failures.map((f) => `${f.person} (${f.failures})`).join(", ")}. Check that these are the people themselves; consider requiring two-factor authentication.
        </p>
      )}
      <Filters action="/app/settings/security-events">
        <Select name="category" label="Type" value={p.category} options={Object.entries(CATEGORIES).map(([k, v]): [string, string] => [k, v])} />
        <Select name="days" label="Period" value={p.days ?? "30"} any={null} options={[["1", "Last day"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["180", "Last 180 days"]]} />
      </Filters>
      <Card>
        <Table caption="Security events" empty="No events in this period." head={["When", "Type", "Event", "By", "About", "Outcome", "Note", "Network"]} rows={events.map((e) => [
          dateTime(e.at), CATEGORIES[e.category], <code key="l" className="text-xs">{e.label}</code>, e.actor ?? "—", e.subject ?? "—",
          <Badge key="o" tone={e.outcome === "success" ? "good" : "bad"}>{e.outcome}</Badge>, e.detail ?? "—", e.network ?? "—",
        ])} />
        {next && <div className="mt-3 flex justify-end"><Link className="btn btn-sm" href={`/app/settings/security-events?${new URLSearchParams({ ...p, before: next })}`}>Older events</Link></div>}
      </Card>
    </>
  );
}
