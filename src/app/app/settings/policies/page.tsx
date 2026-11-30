import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, human, PageHeader, Table } from "@/components/ui";
import { ROLES } from "@/db/schema";
import { load, pageSession } from "@/lib/page";
import { POLICY_VERSION } from "@/modules/governance/eligibility";
import { can, PERMISSIONS } from "@/modules/governance/permissions";

export const metadata = { title: "Policies" };

const CONTROLS: [string, string][] = [
  ["Approval", "A current approval must match the exact content, audience, sender, schedule and policy."], ["Kill switch", "Defers every queued and future send."], ["Suppression", "Checked when building the audience and again before each send. Opt-outs withdraw queued mail at once."],
  ["Lawful basis", "A reviewed record for the recipient's market is required. Unknown means not eligible."], ["Recipients", "Verified or provider-reported business addresses only; personal email domains are rejected."], ["Caps and timing", "Organization, campaign and per-contact caps, send window and business days."],
  ["Environment", "Real outbound email requires production and an explicit environment switch."], ["Sequence", "Stops on reply, opt-out, bounce, complaint or manual pause."],
];

export default async function Policies() {
  const { ctx } = await load(pageSession());
  return (
    <>
      <PageHeader title="Policies" description={<>Enforced by deterministic code, version <Badge>{POLICY_VERSION}</Badge>. These engineering controls are not legal advice; your legal owner must approve market rules before real use.</>} />
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Send controls (all fail closed)"><Table caption="Controls" head={["Control", "Rule"]} rows={CONTROLS} /></Card>
        <Card title={`Role permissions (you are ${human(ctx.role)})`}><Table caption="Permission matrix" head={["Permission", ...ROLES.map(human)]} rows={PERMISSIONS.map((p) => [p, ...ROLES.map((r) => (can(r, p) ? "Yes" : "—"))])} /></Card>
      </div>
    </>
  );
}
