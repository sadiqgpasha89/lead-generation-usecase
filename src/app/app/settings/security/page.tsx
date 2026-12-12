import { ApiForm } from "@/components/client";
import { MfaPanel } from "@/components/mfa-panel";
import { SettingsNav } from "@/components/settings-nav";
import { Badge, Card, Facts, PageHeader } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { getPolicy } from "@/modules/auth/policy";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Security" };

export default async function Security() {
  const { ctx, mfa, organization } = await pageSession();
  const policy = await load(getPolicy(ctx));
  return (
    <>
      <PageHeader title="Security" description="Protect your sign-in with an authenticator app. Backup codes let you in if you lose your device." />
      <SettingsNav />
      <div className="space-y-4">
        {mfa.blocked && <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{organization.name} requires two-factor authentication. Set it up below to continue using the app.</p>}
        <Card title="Your two-factor authentication" actions={<Badge tone={mfa.enrolled ? "good" : "neutral"}>{mfa.enrolled ? "On" : "Off"}</Badge>}>
          <MfaPanel enrolled={mfa.enrolled} />
        </Card>
        <Card title="Sign-in policy" actions={can(ctx.role, "settings:manage") ? <ApiForm small trigger="Change policy" endpoint="security/policy" success="Policy saved." fields={[
          { name: "sessionHours", label: "Longest session (hours, 1 to 24)", type: "number", required: true, value: policy.sessionHours },
          { name: "idleMinutes", label: "Sign out after inactivity (minutes, 15 to 480; 0 turns it off)", type: "number", required: true, value: policy.idleMinutes },
          { name: "minPasswordLength", label: "Minimum password length (12 to 64)", type: "number", required: true, value: policy.minPasswordLength },
          { name: "reason", label: "Reason", required: true },
        ]} /> : undefined}>
          <Facts items={[["Longest session", `${policy.sessionHours} hours`], ["Inactivity sign-out", policy.idleMinutes ? `${policy.idleMinutes} minutes` : "Off"], ["Minimum password length", policy.minPasswordLength]]} />
          <p className="mt-2 text-sm text-slate-600">Tightened limits apply at each person&apos;s next request. Passwords are always checked against a list of common passwords, the person&apos;s email address and simple sequences. Activity is recorded every five minutes. Password history and expiry are not enforced.</p>
        </Card>
        {can(ctx.role, "settings:manage") && (
          <Card title="Two-factor policy" actions={<ApiForm small trigger={mfa.required ? "Make optional" : "Require for everyone"} endpoint="mfa/policy" extra={{ required: !mfa.required }} fields={[{ name: "reason", label: "Reason", required: true }]} />}>
            <p className="text-sm text-slate-600">{mfa.required ? "Every member must have two-factor authentication on. Members without it can only reach this page until they set it up." : "Two-factor authentication is optional. Requiring it needs your own account to have it on first."} Single sign-on does not count as a second factor here; members who sign in through your identity provider must still enrol. Administrators can reset a member who lost their device from Users.</p>
          </Card>
        )}
      </div>
    </>
  );
}
