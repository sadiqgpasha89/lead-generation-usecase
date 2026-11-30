import { AcceptInviteForm } from "@/components/public-forms";
import { readInvitation } from "@/modules/admin/service";

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invitation = await readInvitation(token);
  return (
    <main className="mx-auto mt-16 max-w-md px-4">
      <h1 className="mb-4 text-xl font-semibold">{invitation ? `Join ${invitation.organizationName}` : "Invitation unavailable"}</h1>
      <div className="card">{invitation ? <AcceptInviteForm token={token} email={invitation.invitation.email} /> : <p>This invitation has expired or was already used. Ask an administrator for a new link.</p>}</div>
    </main>
  );
}
