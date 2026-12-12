import { ActionButton, ApiForm } from "@/components/client";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, human, PageHeader, Table } from "@/components/ui";
import { env } from "@/lib/env";
import { load, pageSession } from "@/lib/page";
import { KEY_ROLES, listServiceAccounts } from "@/modules/mcp/keys";

export const metadata = { title: "API keys & MCP" };

export default async function ApiKeys() {
  const { ctx } = await pageSession();
  const keys = await load(listServiceAccounts(ctx));
  const url = `${env().APP_URL}/api/mcp`;
  return (
    <>
      <PageHeader title="API keys & MCP" description="Keys let an MCP client such as Claude read this workspace. Access is read-only and limited to the key's role.">
        <ApiForm primary trigger="Create key" submit="Create key" endpoint="service-accounts" resultKey="key" success="Store the key now in your client's secret store." fields={[
          { name: "name", label: "Name", required: true, help: "For example: Claude Desktop - Priya" },
          { name: "role", label: "Role", type: "select", required: true, options: KEY_ROLES.map((r) => [r, human(r)]), value: "analyst" },
          { name: "expiresInDays", label: "Expires in (days)", type: "number", value: 90 },
        ]} />
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Connect a client">
          <p className="text-sm">Endpoint: <code>{url}</code> (Streamable HTTP, header <code>Authorization: Bearer &lt;key&gt;</code>). Claude Code:</p>
          <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{`claude mcp add --transport http kan-growth ${url} --header "Authorization: Bearer <key>"`}</pre>
        </Card>
        <Card title="Keys">
          <Table caption="API keys" empty="No keys yet." head={["Name", "Role", "Key", "Expires", "Last used", "Status", ""]} rows={keys.map((k) => [
            k.name, human(k.role), <code key="p">{k.keyPrefix}…</code>, dateTime(k.expiresAt), k.lastUsedAt ? dateTime(k.lastUsedAt) : "Never",
            k.revokedAt ? <Badge key="s" tone="warn">Revoked</Badge> : k.expiresAt < new Date() ? <Badge key="s" tone="warn">Expired</Badge> : <Badge key="s" tone="good">Active</Badge>,
            k.revokedAt ? "" : <ActionButton key="r" small label="Revoke" endpoint={`service-accounts/${k.id}/revoke`} confirm={`Revoke ${k.name}? Clients using it stop working immediately.`} />,
          ])} />
        </Card>
      </div>
    </>
  );
}
