import { ApiForm } from "@/components/client";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, dateTime, human, PageHeader, Table } from "@/components/ui";
import { ROLES } from "@/db/schema";
import { load, pageSession } from "@/lib/page";
import { POLICY_VERSION } from "@/modules/governance/eligibility";
import { can, PERMISSIONS } from "@/modules/governance/permissions";
import { countGlobalSuppressions, isPlatformOperator, listGlobalSuppressions, listSuppressions } from "@/modules/governance/suppression";

export const metadata = { title: "Policies" };

const CONTROLS: [string, string][] = [
  ["Approval", "A current approval must match the exact content, audience, sender, schedule and policy."], ["Kill switch", "Defers every queued and future send."], ["Suppression", "Checked globally and per-tenant when building the audience and again before each send. Opt-outs withdraw queued mail at once."],
  ["Lawful basis", "A reviewed record for the recipient's market is required. Unknown means not eligible."], ["Recipients", "Verified or provider-reported business addresses only; personal email domains are rejected."], ["Caps and timing", "Organization, campaign and per-contact caps, send window and business days."],
  ["Environment", "Real outbound email requires production and an explicit environment switch."], ["Sequence", "Stops on reply, opt-out, bounce, complaint or manual pause."],
];

export default async function Policies() {
  const { ctx } = await load(pageSession());
  const tenantSuppressions = await load(listSuppressions(ctx));
  const operator = await isPlatformOperator(ctx);
  const globalSuppressions = operator ? await load(listGlobalSuppressions(ctx)) : [];
  const globalCount = await load(countGlobalSuppressions(ctx));
  return (
    <>
      <PageHeader title="Policies" description={<>Enforced by deterministic code, version <Badge>{POLICY_VERSION}</Badge>. These engineering controls are not legal advice; your legal owner must approve market rules before real use.</>}>
        {can(ctx.role, "suppression:write") && (
          <ApiForm trigger="Suppress (workspace)" endpoint="suppressions" fields={[{ name: "email", label: "Email (optional)", type: "email" }, { name: "domain", label: "Domain (optional)" }, { name: "reason", label: "Reason", required: true }]} />
        )}
        {operator && (
          <ApiForm trigger="Suppress (platform-wide)" endpoint="suppressions/global" fields={[{ name: "email", label: "Email (optional)", type: "email" }, { name: "domain", label: "Domain (optional)" }, { name: "reason", label: "Reason", required: true }]} />
        )}
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Send controls (all fail closed)"><Table caption="Controls" head={["Control", "Rule"]} rows={CONTROLS} /></Card>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Workspace suppression list">
            <Table caption="Workspace suppressions" head={["Scope", "Target", "Source", "Reason", "Effective"]} rows={tenantSuppressions.map((s) => [human(s.scope), s.domain ?? s.contactName ?? "Hashed email", human(s.source), s.reason, dateTime(s.effectiveAt)])} />
          </Card>
          <Card title="Platform-wide suppression list (all workspaces)">
            {operator ? <Table caption="Global suppressions" head={["Scope", "Target", "Source", "Reason", "Effective"]} rows={globalSuppressions.map((s) => [human(s.scope), s.domain ?? "Hashed email", human(s.source), s.reason, dateTime(s.effectiveAt)])} /> : <p className="text-sm text-slate-700">{globalCount} platform-wide suppression(s) apply to every send. Entries are managed by the platform operator; use workspace suppression for your own opt-outs.</p>}
          </Card>
        </div>
        <Card title={`Role permissions (you are ${human(ctx.role)})`}><Table caption="Permission matrix" head={["Permission", ...ROLES.map(human)]} rows={PERMISSIONS.map((p) => [p, ...ROLES.map((r) => (can(r, p) ? "Yes" : "—"))])} /></Card>
      </div>
    </>
  );
}
