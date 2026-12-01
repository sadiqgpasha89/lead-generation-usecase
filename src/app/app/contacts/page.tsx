import Link from "next/link";
import { CsvImport } from "@/components/client";
import { CONTACT_CSV_HELP } from "@/modules/imports/csv-import";
import { can } from "@/modules/governance/permissions";
import { SavedViews } from "@/components/saved-views";
import { country } from "@/components/domain";
import { Badge, Card, Filters, Freshness, human, PageHeader, Pager, percent, Select, Status, Table, TextFilter } from "@/components/ui";
import { verificationEnum } from "@/db/schema";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { contactQuery, listContacts } from "@/modules/contacts/service";

export const metadata = { title: "Contacts" };

export default async function Contacts({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const query = contactQuery.safeParse(p).data ?? contactQuery.parse({});
  const { rows, hasMore } = await load(listContacts(ctx, query));
  return (
    <>
      <PageHeader title="Contacts" description="Business contacts only, with source, verification and suppression state. Personal email addresses are rejected.">
        {can(ctx.role, "contact:write") && <CsvImport endpoint="contacts/import" label="Import contacts CSV" noun="contacts" columns={CONTACT_CSV_HELP} />}
      </PageHeader>
      <Filters action="/app/contacts">
        <TextFilter name="q" label="Name or title" value={p.q} />
        <Select name="verification" label="Verification" value={p.verification} options={verificationEnum.enumValues.map((v) => [v, human(v)])} />
      </Filters>
      <SavedViews ctx={ctx} page="contacts" path="/app/contacts" params={p} />
      <Card>
        <Table caption="Contacts" head={["Name", "Role", "Account", "Email", "Market", "Verification", "Confidence", "Checked", "Suppression"]} rows={rows.map((c) => [
          <Link key="l" className="link" href={`/app/contacts/${c.id}`}>{c.name}</Link>, c.jobTitle ?? "Unknown", c.accountId ? <Link key="a" className="link" href={`/app/accounts/${c.accountId}`}>{c.accountName}</Link> : "—",
          c.email ?? "None recorded", country(c.countryCode), <Status key="v" value={c.verification} />, percent(c.confidence), <Freshness key="f" at={c.lastVerifiedAt} />, c.suppressed ? <Badge key="s" tone="bad">Suppressed</Badge> : "Not suppressed",
        ])} />
        <Pager base="/app/contacts" params={p} page={query.page} hasMore={hasMore} />
      </Card>
    </>
  );
}
