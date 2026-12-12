import Link from "next/link";
import { ActionButton } from "@/components/client";
import { Badge, Card, dateTime, Empty, Filters, human, PageHeader, Select, Table } from "@/components/ui";
import { env } from "@/lib/env";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { listAudiences } from "@/modules/audiences/service";
import { getConnection, MAX_SYNC_BATCH, previewSync, type PlanItem } from "@/modules/crm/service";
import { OWNED_PROPERTIES } from "@/modules/crm/hubspot";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "CRM (HubSpot)" };
const TONE = { create: "info", update: "info", skip: "neutral", blocked: "warn" } as const;

export default async function CrmPage({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const status = await load(getConnection(ctx));
  const connected = status.connection?.status === "connected";
  const audiences = await load(listAudiences(ctx));
  const sync = can(ctx.role, "crm:sync");
  let plan: { items: PlanItem[]; missingProperties: string[] } | null = null;
  let planError: string | null = null;
  if (connected && sync && p.audienceId) {
    try { plan = await previewSync(ctx, { audienceId: p.audienceId }); } catch (e) { planError = e instanceof Error ? e.message : "The preview failed."; }
  }
  const actionable = plan?.items.filter((i) => i.action === "create" || i.action === "update").length ?? 0;
  return (
    <>
      <PageHeader title="CRM (HubSpot)" description="Keeps HubSpot aware of the accounts you prioritise. Company records only: no contacts or emails are sent, existing HubSpot values are never overwritten, and every write is previewed first." />
      <div className="space-y-4">
        <Card title="Connection" actions={can(ctx.role, "integration:manage") ? (connected
          ? <ActionButton small label="Disconnect" endpoint="crm/hubspot/disconnect" confirm="Disconnect HubSpot? Existing mappings are kept." success="Disconnected." />
          : status.configured ? <ActionButton small variant="primary" label="Connect HubSpot" endpoint="crm/hubspot/connect" success="Connected." /> : undefined) : undefined}>
          {!status.configured ? <Empty title="HubSpot is not configured">Set <code>HUBSPOT_ACCESS_TOKEN</code> (a private-app token with CRM company read and write scopes) in the environment, then connect here.</Empty> : (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-slate-600">Status</dt><dd><Badge tone={connected ? "good" : "neutral"}>{connected ? "Connected" : "Not connected"}</Badge></dd>
              <dt className="text-slate-600">Linked accounts</dt><dd>{status.mappedAccounts}</dd>
              <dt className="text-slate-600">Last checked</dt><dd>{status.connection?.lastCheckedAt ? dateTime(status.connection.lastCheckedAt) : "—"}</dd>
              <dt className="text-slate-600">Webhooks</dt><dd>{status.webhooksConfigured ? <>Enabled at <code>{env().APP_URL}/api/webhooks/hubspot</code></> : "Not configured (set HUBSPOT_CLIENT_SECRET to receive lifecycle changes)"}</dd>
            </dl>
          )}
          <p className="mt-3 text-sm text-slate-600">Create these company properties in HubSpot first (this app never changes your HubSpot schema): {OWNED_PROPERTIES.map((n) => <code key={n} className="mr-2">{n}</code>)} — <code>kan_fit_score</code> as a number, <code>kan_top_signal</code> as single-line text.</p>
        </Card>
        {connected && sync && (
          <Card title="Sync an audience">
            <Filters action="/app/crm">
              <Select name="audienceId" label="Audience" value={p.audienceId} any={null} options={audiences.filter((a) => !a.archivedAt).map((a): [string, string] => [a.id, `${a.name} (${a.memberCount})`])} />
            </Filters>
            <p className="mt-2 text-xs text-slate-600">Up to {MAX_SYNC_BATCH} accounts per run. A preview reads HubSpot and changes nothing.</p>
            {planError && <p role="alert" className="mt-3 text-sm text-red-700">{planError}</p>}
            {plan && (
              <div className="mt-3 space-y-3">
                {plan.missingProperties.length > 0 && <p role="status" className="text-sm text-amber-800">Missing in HubSpot: {plan.missingProperties.join(", ")}. Those values will not be written until you create the properties.</p>}
                <Table caption="Proposed CRM changes" empty="This audience has no accounts." head={["Account", "Action", "Why", "Fields"]} rows={plan.items.map((i) => [
                  <Link key="a" className="link" href={`/app/accounts/${i.accountId}`}>{i.name}</Link>, <Badge key="b" tone={TONE[i.action]}>{human(i.action)}</Badge>, i.reason,
                  i.changes.length ? <ul key="c" className="text-xs">{i.changes.map((c) => <li key={c.property}><code>{c.property}</code>: {c.from ?? "empty"} → {c.to}</li>)}</ul> : "—",
                ])} />
                {actionable > 0 && <ActionButton variant="primary" label={`Apply ${actionable} change${actionable === 1 ? "" : "s"} to HubSpot`} endpoint="crm/hubspot/sync" body={{ audienceId: p.audienceId }} confirm="Write these changes to HubSpot? The plan is re-checked just before writing." success="Sync finished. Reload to see the result." />}
              </div>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
