import { ActionButton, ApiForm } from "@/components/client";
import { options } from "@/components/domain";
import { SettingsNav } from "@/components/settings-nav";
import { Card, date, human, PageHeader, Status, Table } from "@/components/ui";
import { ROLES } from "@/db/schema";
import { load, pageSession } from "@/lib/page";
import { listMembers } from "@/modules/admin/service";

export const metadata = { title: "Users and roles" };

export default async function Users() {
  const { ctx } = await pageSession();
  const d = await load(listMembers(ctx));
  return (
    <>
      <PageHeader title="Users and roles" description="Changing a role or status signs the user out. Invitation links expire after seven days.">
        <ApiForm primary trigger="Invite user" submit="Create invitation link" endpoint="users/invite" resultKey="inviteUrl" success="Share the link securely. The app does not email it." fields={[{ name: "email", label: "Email", type: "email", required: true }, { name: "role", label: "Role", type: "select", required: true, options: options(ROLES) }]} />
      </PageHeader>
      <SettingsNav />
      <div className="space-y-4">
        <Card title="Members"><Table caption="Members" head={["Name", "Email", "Role", "Status", "Two-factor", "Actions"]} rows={d.members.map((m) => [m.name, m.email, human(m.role), <Status key="s" value={m.status} />, m.mfaEnrolled ? "On" : "Off",
          m.userId === ctx.userId ? "You" : <span key="a" className="flex gap-2"><ApiForm small trigger="Change role" endpoint={`users/${m.userId}`} fields={[{ name: "role", label: "Role", type: "select", required: true, options: options(ROLES), value: m.role }]} />{m.mfaEnrolled && <ApiForm small trigger="Reset two-factor" endpoint={`users/${m.userId}/mfa-reset`} success="Two-factor removed. They are signed out and must set it up again." fields={[{ name: "reason", label: "Reason (for example, lost device)", required: true }]} />}<ActionButton small label={m.status === "active" ? "Deactivate" : "Reactivate"} endpoint={`users/${m.userId}`} body={{ status: m.status === "active" ? "inactive" : "active" }} confirm={`${m.status === "active" ? "Remove" : "Restore"} access for ${m.name}?`} /></span>,
        ])} /></Card>
        <Card title="Open invitations"><Table caption="Invitations" empty="No open invitations." head={["Email", "Role", "Expires"]} rows={d.invitations.map((i) => [i.email, human(i.role), date(i.expiresAt)])} /></Card>
      </div>
    </>
  );
}
