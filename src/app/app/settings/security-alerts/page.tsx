import { ActionButton, ApiForm } from "@/components/client";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, Empty, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { FAILED_THRESHOLD, listWebhooks, RULES, type RuleId } from "@/modules/security/alerts";

export const metadata = { title: "Security alerts" };
const TONE = { sent: "good", pending: "info", failed: "warn", dead: "bad" } as const;

export default async function SecurityAlerts() {
  const { ctx } = await pageSession();
  const { webhooks, deliveries } = await load(listWebhooks(ctx));
  const ruleOptions = (Object.keys(RULES) as RuleId[]).map((k): [string, string] => [k, RULES[k].label]);
  return (
    <>
      <PageHeader title="Security alerts" description="Send signed webhook notifications to your own systems when security-relevant events happen. Payloads hold event names, times and internal ids only.">
        <ApiForm primary trigger="Add webhook" endpoint="security/alerts" resultKey="secret" success="Webhook added. Copy the signing secret now; it is not shown again." fields={[
          { name: "name", label: "Name", required: true }, { name: "url", label: "HTTPS address", type: "url", required: true, help: "Must be a public https address. Treat it as confidential." },
          { name: "rules", label: "Notify me about", type: "multi", options: ruleOptions, required: true },
        ]} />
        <ActionButton label="Check and send now" endpoint="security/alerts-dispatch" success="Checked." />
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Webhooks">
          {webhooks.length ? (
            <Table caption="Alert webhooks" head={["Name", "Host", "Rules", "Status", ""]} rows={webhooks.map((w) => [
              w.name, w.host, <ul key="r" className="text-xs">{w.rules.map((r) => <li key={r}>{RULES[r as RuleId]?.label ?? r}</li>)}</ul>, <Badge key="s" tone={w.enabled ? "good" : "neutral"}>{w.enabled ? "On" : "Off"}</Badge>,
              <span key="a" className="flex flex-wrap gap-1">
                <ActionButton small label="Send test" endpoint={`security/alerts/${w.id}/test`} success="Test delivered." />
                <ActionButton small label={w.enabled ? "Turn off" : "Turn on"} endpoint={`security/alerts/${w.id}`} body={{ enabled: !w.enabled }} />
                <ActionButton small variant="danger" label="Delete" endpoint={`security/alerts/${w.id}/delete`} confirm={`Delete ${w.name}? Pending deliveries are discarded.`} />
              </span>,
            ])} />
          ) : <Empty title="No webhooks">Add an endpoint to be told about legal holds, two-factor resets, SSO changes, role changes and repeated failed sign-ins.</Empty>}
          <p className="mt-3 text-sm text-slate-600">Each request carries <code>x-kan-signature: t=…,v1=…</code>, the HMAC-SHA256 of <code>&quot;t.body&quot;</code> with your secret, and a stable <code>x-kan-delivery</code> id. Reject old timestamps and ignore ids you have seen. Failed deliveries are retried up to five times with growing delays. Repeated failed sign-ins means {FAILED_THRESHOLD} or more in an hour for one member. Changes made through the app trigger a check immediately; other events are picked up by the daily run or &quot;Check and send now&quot;.</p>
        </Card>
        <Card title="Recent deliveries">
          <Table caption="Alert deliveries" empty="Nothing delivered yet." head={["When", "Rule", "Status", "Attempts", "Last error"]} rows={deliveries.map((d) => [
            dateTime(d.createdAt), RULES[d.rule as RuleId]?.label ?? d.rule, <Badge key="s" tone={TONE[d.status as keyof typeof TONE] ?? "neutral"}>{d.status}</Badge>, d.attempts, d.lastError ?? "—",
          ])} />
        </Card>
      </div>
    </>
  );
}
