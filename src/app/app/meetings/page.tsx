import Link from "next/link";
import { Card, dateTime, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listMeetings } from "@/modules/sales/service";

export const metadata = { title: "Meetings" };

export default async function Meetings() {
  const { ctx } = await pageSession();
  const rows = await load(listMeetings(ctx));
  return (
    <>
      <PageHeader title="Meetings" description="Meetings recorded in this workspace. Calendar integration is not connected, so no invitations are sent." />
      <Card>
        <Table caption="Meetings" empty="Schedule a meeting from an opportunity." head={["Meeting", "Account", "Contact", "Starts (attendee zone)", "Owner", "Status"]} rows={rows.map((r) => [
          r.meeting.opportunityId ? <Link key="l" className="link" href={`/app/sales/opportunities/${r.meeting.opportunityId}`}>{r.meeting.title}</Link> : r.meeting.title, r.accountName, r.contactName ?? "—", `${dateTime(r.meeting.startsAt, r.meeting.timezone)} (${r.meeting.timezone})`, r.owner ?? "—", <Status key="s" value={r.meeting.status} />,
        ])} />
      </Card>
    </>
  );
}
