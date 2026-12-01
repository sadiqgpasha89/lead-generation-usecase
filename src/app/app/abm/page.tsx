import Link from "next/link";
import { ApiForm } from "@/components/client";
import { Badge, Card, Empty, human, PageHeader, percent, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { accountQuery, listAccounts } from "@/modules/accounts/service";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";
import { computePipelineForecast, listAbmOverview } from "@/modules/intelligence/service";

export const metadata = { title: "ABM & Forecasting" };

export default async function AbmPage() {
  const { ctx } = await pageSession();
  const lists = await load(listAbmOverview(ctx));
  const forecast = await load(computePipelineForecast(ctx));
  const services = await load(listServices(ctx));
  const accounts = await load(listAccounts(ctx, accountQuery.parse({ limit: 50 })));

  return (
    <>
      <PageHeader
        title="Account-Based Marketing & Pipeline Forecast"
        description="Coordinate Tier 1–3 target account lists, monitor buying committee coverage, and inspect weighted pipeline projections."
      >
        {can(ctx.role, "campaign:write") && (
          <ApiForm primary trigger="Create ABM list" endpoint="abm/lists" fields={[
            { name: "name", label: "List name", required: true },
            { name: "tier", label: "Tier", type: "select", options: [["tier_1", "Tier 1 (Strategic)"], ["tier_2", "Tier 2 (High-fit)"], ["tier_3", "Tier 3 (Programmatic)"]] },
            { name: "serviceOfferingId", label: "Service focus", type: "select", options: services.map((s) => [s.id, s.name]) },
            { name: "objective", label: "ABM objective" },
          ]} />
        )}
      </PageHeader>
      <div className="space-y-6">
        <Card title="Weighted Pipeline Forecast (Model-Derived)" actions={<Badge tone="warn">Advisory · Not Committed Revenue</Badge>}>
          {forecast.byCurrency ? (
            <div className="space-y-2 text-sm">
              <div className="grid gap-3 sm:grid-cols-3">
                {Object.entries(forecast.byCurrency).map(([cur, v]) => (
                  <div key={cur} className="rounded border border-slate-200 p-3">
                    <p className="text-xs font-semibold uppercase text-slate-600">{cur} ({v.count} valued open opps)</p>
                    <p className="mt-1 text-lg font-semibold">Weighted: {cur} {v.weightedForecast.toLocaleString("en-IN")}</p>
                    <p className="text-xs text-slate-600">Unweighted: {cur} {v.unweightedOpen.toLocaleString("en-IN")}</p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-600">Value coverage: {percent(forecast.coverage)} of {forecast.openOpportunitiesCount} open opportunities. {forecast.disclosure}</p>
            </div>
          ) : (
            <p className="text-sm text-slate-600">{forecast.disclosure}</p>
          )}
        </Card>

        {lists.length ? lists.map(({ list, serviceName, accounts: members }) => (
          <Card
            key={list.id}
            title={`${list.name} · ${human(list.tier)}${serviceName ? ` · ${serviceName}` : ""}`}
            actions={can(ctx.role, "campaign:write") && accounts.rows.length ? (
              <ApiForm small trigger="Add account" endpoint={`abm/lists/${list.id}/accounts`} fields={[
                { name: "accountId", label: "Account", type: "select", required: true, options: accounts.rows.map((a) => [a.id, a.name]) },
                { name: "notes", label: "ABM note" },
              ]} />
            ) : undefined}
          >
            {members.length ? (
              <Table
                caption={list.name}
                head={["Account", "Industry", "Score", "Buying Committee Coverage", "Notes"]}
                rows={members.map((m) => [
                  <Link key="a" className="link font-medium" href={`/app/accounts/${m.accountId}`}>{m.legalName}</Link>,
                  m.industry ?? "Unknown",
                  m.score !== null ? <Badge key="s" tone={m.score >= 60 ? "good" : "neutral"}>{m.score}</Badge> : "Unscored",
                  <Badge key="c" tone={m.committeeCoveragePercent >= 40 ? "good" : "warn"}>{m.committeeCoveragePercent}% mapped</Badge>,
                  m.notes ?? "—",
                ])}
              />
            ) : <Empty title="No accounts added to this ABM list yet" />}
          </Card>
        )) : <Empty title="No ABM target lists created yet" />}
      </div>
    </>
  );
}
