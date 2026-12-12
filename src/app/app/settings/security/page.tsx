import { ApiForm } from "@/components/client";
import { MfaPanel } from "@/components/mfa-panel";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, PageHeader } from "@/components/ui";
import { pageSession } from "@/lib/page";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Security" };

export default async function Security() {
  const { ctx, mfa, organization } = await pageSession();
  return (
    <>
      <PageHeader title="Security" description="Protect your sign-in with an authenticator app. Backup codes let you in if you lose your device." />
      <SettingsNav />
      <div className="space-y-4">
        {mfa.blocked && <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{organization.name} requires two-factor authentication. Set it up below to continue using the app.</p>}
        <Card title="Your two-factor authentication" actions={<Badge tone={mfa.enrolled ? "good" : "neutral"}>{mfa.enrolled ? "On" : "Off"}</Badge>}>
          <MfaPanel enrolled={mfa.enrolled} />
        </Card>
        {can(ctx.role, "settings:manage") && (
          <Card title="Organization policy" actions={<ApiForm small trigger={mfa.required ? "Make optional" : "Require for everyone"} endpoint="mfa/policy" extra={{ required: !mfa.required }} fields={[{ name: "reason", label: "Reason", required: true }]} />}>
            <p className="text-sm text-slate-600">{mfa.required ? "Every member must have two-factor authentication on. Members without it can only reach this page until they set it up." : "Two-factor authentication is optional. Requiring it needs your own account to have it on first."} Single sign-on does not count as a second factor here; members who sign in through your identity provider must still enrol. Administrators can reset a member who lost their device from Users.</p>
          </Card>
        )}
      </div>
    </>
  );
}
