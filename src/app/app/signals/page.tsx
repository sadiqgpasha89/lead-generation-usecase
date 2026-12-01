import Link from "next/link";
import { signalOptions } from "@/components/domain";
import { CsvImport } from "@/components/client";
import { SIGNAL_CSV_HELP } from "@/modules/imports/csv-import";
import { can } from "@/modules/governance/permissions";
import { SavedViews } from "@/components/saved-views";
import { Card, date, Filters, Freshness, human, PageHeader, Pager, percent, Select, Status, Table } from "@/components/ui";
import { signalStatusEnum } from "@/db/schema";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listSignals, signalQuery } from "@/modules/signals/service";

export const metadata = { title: "Signals" };

export default async function Signals({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const query = signalQuery.safeParse(p).data ?? signalQuery.parse({});
  const { rows, hasMore } = await load(listSignals(ctx, query));
  return (
    <>
      <PageHeader title="Buying signals" description="Only accepted, evidence-backed and unexpired signals contribute to scores.">
        {can(ctx.role, "account:write") && <CsvImport endpoint="signals/import" label="Import signals CSV" noun="signals" columns={SIGNAL_CSV_HELP} />}
      </PageHeader>
      <Filters action="/app/signals">
        <Select name="status" label="Review state" value={p.status} options={signalStatusEnum.enumValues.map((s) => [s, human(s)])} />
        <Select name="type" label="Category" value={p.type} options={signalOptions} />
      </Filters>
      <SavedViews ctx={ctx} page="signals" path="/app/signals" params={p} />
      <Card>
        <Table caption="Signals" head={["Signal", "Account", "Category", "Event date", "Detected", "Freshness", "Confidence", "Review"]} rows={rows.map((r) => [
          <Link key="l" className="link" href={`/app/signals/${r.signal.id}`}>{r.signal.title}</Link>, r.accountName, human(r.signal.signalType), date(r.signal.eventDate), date(r.signal.detectedAt), <Freshness key="f" at={r.signal.eventDate} />, percent(r.signal.confidence), <Status key="s" value={r.signal.status} />,
        ])} />
        <Pager base="/app/signals" params={p} page={query.page} hasMore={hasMore} />
      </Card>
    </>
  );
}
