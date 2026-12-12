import { ActionButton, ApiForm } from "@/components/client";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, Empty, PageHeader, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { FAILED_THRESHOLD, getEmailAlerts, getMyEmailPreferences, listWebhooks, RULES, type RuleId } from "@/modules/security/alerts";

export const metadata = { title: "Security alerts" };
const TONE = { sent: "good", pending: "info", failed: "warn", dead: "bad" } as const;

export default async function SecurityAlerts() {
  const { ctx } = await pageSession();
  const { webhooks, deliveries } = await load(listWebhooks(ctx));
  const mail = await load(getEmailAlerts(ctx));
  const mine = await load(getMyEmailPreferences(ctx));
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
        <Card title="Email alerts">
          <p className="mb-3 text-sm text-slate-600">
            Email every active owner and administrator when a selected event happens. Messages name the event and time and link to the security events page; they hold no reasons or member details.
            {" "}Status: {mail.rules.length ? <Badge tone="good">On for {mail.rules.length} rule{mail.rules.length === 1 ? "" : "s"}</Badge> : <Badge tone="neutral">Off</Badge>}.
            {" "}{mail.simulated ? "Email is in mock mode here: messages are recorded, not delivered." : mail.sender ? "Sender is configured." : "No sender address is configured (SYSTEM_EMAIL_FROM), so nothing can be sent."}
          </p>
          <ApiForm primary trigger="Choose email rules" endpoint="security/alerts/email" success="Email alert rules saved." fields={[
            { name: "rules", label: "Email me about", type: "multi", options: ruleOptions, help: "Leave empty to turn email alerts off. Only events after you save are emailed." },
            { name: "reason", label: "Reason", required: true },
          ]} />
          <p className="mt-3 text-sm text-slate-600">
            Your own setting: {mine.receives ? (mine.mutedRules.length ? `you have muted ${mine.mutedRules.map((r) => RULES[r as RuleId]?.label ?? r).join(", ")}.` : "you receive every selected rule.") : "you are not an email recipient (only active owners and administrators are, once rules are selected)."}
          </p>
          <ApiForm trigger="My email preferences" endpoint="security/alerts/email/mine" success="Preferences saved." fields={[
            { name: "mutedRules", label: "Do not email me about", type: "multi", options: ruleOptions, help: "This only reduces the mail you get. Leave empty to receive everything your organization selected." },
          ]} />
          <div className="mt-3">
            <Table caption="Alert emails" empty="No alert emails yet." head={["When", "Rule", "Status", "Attempts", "Last error"]} rows={mail.recent.map((d) => [
              dateTime(d.createdAt), RULES[d.rule as RuleId]?.label ?? d.rule, <Badge key="s" tone={TONE[d.status as keyof typeof TONE] ?? "neutral"}>{d.status}</Badge>, d.attempts, d.lastError ?? "—",
            ])} />
          </div>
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
