import Link from "next/link";
import { ApiForm, AutoRefresh } from "@/components/client";
import { MessageTable, ReplyList } from "@/components/messages";
import { Card, date, human, PageHeader, Status, Table } from "@/components/ui";
import { env } from "@/lib/env";
import { load, pageSession } from "@/lib/page";
import { listCampaigns } from "@/modules/campaigns/service";
import { can } from "@/modules/governance/permissions";
import { listSuppressions } from "@/modules/governance/suppression";
import { listMessages } from "@/modules/outreach/service";
import { listReplies } from "@/modules/replies/service";

export const metadata = { title: "Outreach" };

export default async function Outreach() {
  const { ctx } = await pageSession();
  const campaigns = await load(listCampaigns(ctx));
  const messages = await load(listMessages(ctx, undefined, 60));
  const replies = await load(listReplies(ctx));
  const suppressions = await load(listSuppressions(ctx));
  const perms = { simulate: env().DEMO_MODE && can(ctx.role, "campaign:write"), retry: can(ctx.role, "campaign:activate"), review: can(ctx.role, "reply:review") && can(ctx.role, "contact:read_pii") };
  return (
    <>
      <PageHeader title="Outreach" description="Sequences, delivery states, replies and suppressions. There is no force-send option.">
        {can(ctx.role, "suppression:write") && <ApiForm trigger="Add suppression" endpoint="suppressions" fields={[{ name: "email", label: "Email address", type: "email" }, { name: "domain", label: "or entire domain" }, { name: "reason", label: "Reason", required: true }]} />}
      </PageHeader>
      <AutoRefresh active={replies.some((r) => r.reply.reviewRequired && !r.reply.classification)} />
      <div className="space-y-4">
        <Card title="Replies"><ReplyList rows={replies} perms={perms} /></Card>
        <Card title="Sequences"><Table caption="Sequences" head={["Campaign", "Status", "Steps", "Sent", "Replies", "Created"]} rows={campaigns.map((c) => [<Link key="l" className="link" href={`/app/outreach/${c.campaign.id}`}>{c.campaign.name}</Link>, <Status key="s" value={c.campaign.status} />, c.campaign.channelConfig.steps.length, c.sent, c.replies, date(c.campaign.createdAt)])} /></Card>
        <Card title="Latest message activity"><MessageTable rows={messages} perms={perms} /></Card>
        <Card title="Suppression list"><Table caption="Suppressions" head={["Contact / domain", "Scope", "Reason", "Source", "Effective"]} rows={suppressions.map((s) => [s.contactName ?? s.domain ?? "Address (stored as hash)", human(s.scope), s.reason, human(s.source), date(s.effectiveAt)])} /></Card>
      </div>
    </>
  );
}
