import { ActionButton, AutoRefresh } from "@/components/client";
import { MessageTable, ReplyList } from "@/components/messages";
import { Card, PageHeader, Status, Table } from "@/components/ui";
import { env } from "@/lib/env";
import { load, pageSession, requireId } from "@/lib/page";
import { getCampaign } from "@/modules/campaigns/service";
import { can } from "@/modules/governance/permissions";
import { listMessages } from "@/modules/outreach/service";
import { listReplies, pausedRecipients } from "@/modules/replies/service";

export default async function CampaignOutreach({ params }: { params: Promise<{ campaignId: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).campaignId);
  const { campaign } = await load(getCampaign(ctx, id));
  const messages = await load(listMessages(ctx, id, 300));
  const replies = await load(listReplies(ctx, id));
  const recipients = await load(pausedRecipients(ctx, id));
  const pii = can(ctx.role, "contact:read_pii");
  const perms = { simulate: env().DEMO_MODE && can(ctx.role, "campaign:write"), retry: can(ctx.role, "campaign:activate"), review: can(ctx.role, "reply:review") && pii };
  return (
    <>
      <PageHeader title={campaign.name} crumbs={[["Outreach", "/app/outreach"], ["Campaign", `/app/campaigns/${id}`]]} description={<Status value={campaign.status} />}>
        {campaign.status === "active" && can(ctx.role, "campaign:activate") && <ActionButton variant="primary" label="Process due messages" endpoint={`campaigns/${id}/process`} success="Processed." />}
      </PageHeader>
      <AutoRefresh active={replies.some((r) => !r.reply.classification)} />
      <div className="space-y-4">
        <Card title="Replies"><ReplyList rows={replies} perms={perms} /></Card>
        <Card title="Messages"><MessageTable rows={messages} perms={perms} /></Card>
        <Card title="Recipients">
          <Table caption="Recipients" empty="No approved audience yet." head={["Contact", "State", "Control"]} rows={[...new Map(recipients.map((r) => [r.contactId, r])).values()].map((r) => [pii ? r.name : "Restricted", <Status key="s" value={r.paused ? "paused" : "included"} />, can(ctx.role, "campaign:pause") ? <ActionButton key="a" small label={r.paused ? "Resume recipient" : "Pause recipient"} endpoint={`campaigns/${id}/recipients`} body={{ contactId: r.contactId, paused: !r.paused }} /> : "—"])} />
        </Card>
      </div>
    </>
  );
}
