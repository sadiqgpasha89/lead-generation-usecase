import { ApiForm } from "@/components/client";
import { country } from "@/components/domain";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, Facts, PageHeader } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Organization settings" };

export default async function Organization() {
  const { ctx, organization } = await load(pageSession());
  const s = organization.settings;
  return (
    <>
      <PageHeader title="Organization" description="Sending identity, markets, limits and retention. Material changes void existing campaign approvals.">
        {can(ctx.role, "settings:manage") && <ApiForm primary trigger="Edit settings" endpoint="settings" fields={[
          { name: "senderName", label: "Sender name", required: true, value: s.senderName }, { name: "senderEmail", label: "Sender email", type: "email", required: true, value: s.senderEmail }, { name: "senderVerified", label: "Sender domain verified (SPF, DKIM, DMARC)", type: "checkbox", value: s.senderVerified, help: "Changing the address resets verification." },
          { name: "postalFooter", label: "Sender identification footer", type: "textarea", required: true, value: s.postalFooter }, { name: "allowedMarkets", label: "Enabled markets", type: "codes", value: s.allowedMarkets },
          { name: "dailySendCap", label: "Daily send cap", type: "number", required: true, value: s.dailySendCap }, { name: "contactFrequencyCapPerWeek", label: "Messages per contact per week", type: "number", required: true, value: s.contactFrequencyCapPerWeek }, { name: "replyRetentionDays", label: "Reply content retention (days)", type: "number", required: true, value: s.replyRetentionDays },
          { name: "allowSelfApproval", label: "Allow requesters to approve their own campaigns", type: "checkbox", value: s.allowSelfApproval }, { name: "reason", label: "Reason for change", required: true },
        ]} />}
      </PageHeader>
      <SettingsNav />
      <Card title={organization.name}>
        <Facts items={[["Sender", `${s.senderName} <${s.senderEmail}>`], ["Sender verification", <Badge key="v" tone={s.senderVerified ? "good" : "bad"}>{s.senderVerified ? "Marked verified" : "Not verified"}</Badge>], ["Footer", s.postalFooter], ["Enabled markets", s.allowedMarkets.map(country).join(", ") || "None"], ["Daily send cap", s.dailySendCap], ["Weekly cap per contact", s.contactFrequencyCapPerWeek], ["Reply retention", `${s.replyRetentionDays} days`], ["Self-approval", s.allowSelfApproval ? "Allowed" : "Not allowed"], ["Time zone", organization.timezone]]} />
      </Card>
    </>
  );
}
