import { ActionButton, ApiForm } from "@/components/client";
import { options } from "@/components/domain";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, Empty, Facts, human, PageHeader, Table } from "@/components/ui";
import { env } from "@/lib/env";
import { load, pageSession } from "@/lib/page";
import { listScimTokens } from "@/modules/identity/scim";
import { getSso, PROVISIONED_ROLES } from "@/modules/identity/sso";

export const metadata = { title: "Identity" };
const STATUS_TONE = { active: "good", draft: "warn", disabled: "neutral" } as const;

export default async function Identity() {
  const { ctx } = await pageSession();
  const [s, tokens] = await Promise.all([load(getSso(ctx)), load(listScimTokens(ctx))]);
  const c = s.connection;
  const verified = s.domains.filter((d) => d.verified).length;
  const scimBase = `${env().APP_URL.replace(/\/$/, "")}/api/scim/v2`;
  return (
    <>
      <PageHeader title="Identity" description="Single sign-on with OpenID Connect and automatic user provisioning with SCIM 2.0. Not yet verified against a live identity provider: test with a staging tenant first.">
        <ApiForm primary trigger={c ? "Edit SSO connection" : "Set up SSO"} endpoint="identity/sso" success="Saved. Test the connection, then activate it." fields={[
          { name: "issuer", label: "Issuer URL", required: true, type: "url", value: c?.issuer, help: "The https address that serves /.well-known/openid-configuration." },
          { name: "clientId", label: "Client ID", required: true, value: c?.clientId },
          { name: "clientSecret", label: c ? "Client secret (leave blank to keep the current one)" : "Client secret", type: "password", required: !c },
          { name: "defaultRole", label: "Role for people created at first sign-in", type: "select", required: true, options: options(PROVISIONED_ROLES), value: c?.defaultRole ?? "analyst" },
          { name: "jitProvisioning", label: "Create accounts automatically at first sign-in", type: "checkbox", value: c?.jitProvisioning ?? false },
          { name: "enforced", label: "Require SSO (password sign-in is blocked, except for owners)", type: "checkbox", value: c?.enforced ?? false },
        ]} />
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Single sign-on (OpenID Connect)" actions={c && (
          <span className="flex gap-2">
            <ActionButton small label="Test connection" endpoint="identity/sso/test" success="The provider's discovery document is valid." />
            {c.status === "active"
              ? <ActionButton small label="Disable" endpoint="identity/sso/disable" confirm="Disable single sign-on? People will need another way to sign in." success="SSO disabled." />
              : <ActionButton small variant="primary" label="Activate" endpoint="identity/sso/activate" success="SSO is live." confirm="Activate single sign-on for your verified domains?" />}
          </span>
        )}>
          {c ? (
            <Facts items={[
              ["Status", <Badge key="s" tone={STATUS_TONE[c.status as keyof typeof STATUS_TONE] ?? "neutral"}>{human(c.status)}</Badge>], ["Issuer", c.issuer], ["Client ID", c.clientId], ["Client secret", "Stored encrypted, never shown"],
              ["Redirect URI to register at the provider", <code key="r" className="text-xs">{s.redirectUri}</code>], ["New accounts", c.jitProvisioning ? `Created automatically as ${human(c.defaultRole)}` : "Not created automatically"],
              ["Password sign-in", c.enforced ? "Blocked while SSO is active (owners keep a break-glass path)" : "Allowed"], ["Last tested", c.lastTestedAt ? dateTime(c.lastTestedAt) : "Never"], ["Last SSO sign-in", c.lastLoginAt ? dateTime(c.lastLoginAt) : "None yet"],
            ]} />
          ) : <Empty title="SSO is not set up">Register this app with your identity provider, then choose Set up SSO. The provider must return a verified email address.</Empty>}
        </Card>
        <Card title="Email domains" actions={<ApiForm small trigger="Add domain" endpoint="identity/sso/domains" success="Add the DNS record shown below, then verify." fields={[{ name: "domain", label: "Domain", required: true, help: "For example example.com. Free mail domains cannot be claimed." }]} />}>
          <p className="mb-2 text-sm text-slate-600">Only verified domains route sign-ins and may be provisioned. Prove ownership by publishing a DNS TXT record. {verified ? "" : "SSO cannot be activated until one domain is verified."}</p>
          <Table caption="Email domains" empty="No domains yet." head={["Domain", "Status", "DNS TXT record to publish", ""]} rows={s.domains.map((d) => [
            d.domain, <Badge key="v" tone={d.verified ? "good" : "warn"}>{d.verified ? "Verified" : "Pending"}</Badge>,
            d.verified ? "—" : <span key="t" className="text-xs">Host <code>{d.dnsHost}</code><br />Value <code>{d.dnsValue}</code></span>,
            <span key="a" className="flex gap-2">{!d.verified && <ActionButton small label="Verify" endpoint={`identity/sso/domains/${d.id}/verify`} success="Domain verified." />}<ActionButton small label="Remove" endpoint={`identity/sso/domains/${d.id}/remove`} confirm={`Remove ${d.domain}?${d.verified && verified === 1 ? " SSO will be disabled because no verified domain would remain." : ""}`} success="Removed." /></span>,
          ])} />
        </Card>
        <Card title="User provisioning (SCIM 2.0)" actions={
          <ApiForm small trigger="Create SCIM token" endpoint="identity/scim/tokens" resultKey="token" success="Token created." fields={[
            { name: "name", label: "Name", required: true, value: "Identity provider" }, { name: "defaultRole", label: "Role for provisioned users", type: "select", required: true, options: options(PROVISIONED_ROLES), value: "analyst" },
            { name: "expiresInDays", label: "Expires in (days)", type: "number", value: 180 },
          ]} />
        }>
          <p className="mb-2 text-sm text-slate-600">Base URL <code>{scimBase}</code>. Supports users only: create, update, deactivate and filter by <code>userName</code> or <code>externalId</code>. Roles are never set by the provider, and owners and administrators cannot be changed through SCIM. Removing a user deactivates their access and keeps their records.</p>
          <Table caption="SCIM tokens" empty="No tokens yet." head={["Name", "Token", "Role", "Expires", "Last used", ""]} rows={tokens.map((t) => [
            t.name, <code key="p" className="text-xs">{t.tokenPrefix}…</code>, human(t.defaultRole), dateTime(t.expiresAt), t.lastUsedAt ? dateTime(t.lastUsedAt) : "Never",
            t.revokedAt ? <Badge key="r" tone="neutral">Revoked</Badge> : <ActionButton key="x" small label="Revoke" endpoint={`identity/scim/tokens/${t.id}/revoke`} confirm={`Revoke ${t.name}? The provider will stop syncing.`} success="Revoked." />,
          ])} />
        </Card>
      </div>
    </>
  );
}
