import { AuthShell } from "@/components/auth-shell";
import { AcceptInviteForm } from "@/components/public-forms";
import { readInvitation } from "@/modules/admin/service";

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invitation = await readInvitation(token);
  return (
    <AuthShell title={invitation ? `Join ${invitation.organizationName}` : "Invitation unavailable"}>
      {invitation ? <AcceptInviteForm token={token} email={invitation.invitation.email} /> : <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">This invitation has expired or was already used. Ask an administrator for a new link.</p>}
    </AuthShell>
  );
}
