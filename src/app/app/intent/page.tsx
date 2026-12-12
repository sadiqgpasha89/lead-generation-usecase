import Link from "next/link";
import { ApiForm } from "@/components/client";
import { Badge, Card, dateTime, Empty, Filters, human, PageHeader, Select, Table, TextFilter } from "@/components/ui";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { can } from "@/modules/governance/permissions";
import { INTENT_SOURCE_TYPES, listTopicAccounts, listTopics, topicAccountsQuery, type Trend } from "@/modules/intent/service";

export const metadata = { title: "Intent & Topics" };
const TONE: Record<Trend, "good" | "info" | "neutral" | "warn"> = { new: "info", rising: "good", stable: "neutral", declining: "warn" };

export default async function IntentPage({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const topics = await load(listTopics(ctx));
  const selected = topics.find((t) => t.id === p.topic) ?? topics[0];
  const query = topicAccountsQuery.safeParse(p).data ?? topicAccountsQuery.parse({});
  const result = selected ? await load(listTopicAccounts(ctx, selected.id, query)) : null;
  const write = can(ctx.role, "intent:write");
  return (
    <>
      <PageHeader title="Intent & Topics" description="Topic activity recorded from a named source: a licensed provider, your own first-party activity, or an operator import. Nothing here is estimated by this application.">
        {write && <ApiForm primary trigger="New topic" endpoint="intent/topics" fields={[
          { name: "name", label: "Topic name", required: true }, { name: "description", label: "Description" }, { name: "keywords", label: "Keywords (comma separated)", type: "codes" },
        ]} />}
        {write && selected && <ApiForm trigger="Record observation" endpoint="intent/observations" extra={{ topicId: selected.id }} fields={[
          { name: "observations.0.domain", label: "Account domain", required: true }, { name: "observations.0.score", label: "Score (0–100)", type: "number", required: true },
          { name: "observations.0.observedAt", label: "Observed at", type: "datetime", required: true },
          { name: "observations.0.sourceType", label: "Source type", type: "select", required: true, options: INTENT_SOURCE_TYPES.map((s) => [s, human(s)]) },
          { name: "observations.0.sourceName", label: "Source name", required: true },
        ]} />}
      </PageHeader>
      {!topics.length ? <Empty title="No topics yet">Create a topic, then record observations from your intent provider or first-party data.</Empty> : (
        <>
          <Filters action="/app/intent">
            <Select name="topic" label="Topic" value={selected?.id} any={null} options={topics.map((t) => [t.id, t.name])} />
            <Select name="trend" label="Trend" value={p.trend} options={(["new", "rising", "stable", "declining"] as const).map((t) => [t, human(t)])} />
            <TextFilter name="minScore" label="Minimum score" type="number" value={p.minScore} />
            <Select name="lookbackDays" label="Lookback" value={p.lookbackDays} any={null} options={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]} />
          </Filters>
          <Card title={selected ? `${selected.name} · last ${query.lookbackDays} days` : undefined}>
            <Table caption="Accounts by topic" empty="No observations in this window." head={["Account", "Score", "Prior", "Trend", "Observed", "Source"]} rows={(result?.results ?? []).map((r) => [
              <Link key="a" className="link" href={`/app/accounts/${r.accountId}`}>{r.name}</Link>, r.score, r.priorScore ?? "—", <Badge key="t" tone={TONE[r.trend]}>{human(r.trend)}</Badge>,
              dateTime(r.observedAt), `${human(r.sourceType)} · ${r.sourceName}`,
            ])} />
          </Card>
        </>
      )}
    </>
  );
}
