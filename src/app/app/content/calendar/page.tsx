import Link from "next/link";
import { Badge, Card, dateTime, Empty, human, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listCampaigns } from "@/modules/campaigns/service";
import { listExperiments } from "@/modules/campaigns/journeys";
import { listContent } from "@/modules/content/service";
import { listMessages } from "@/modules/outreach/service";

export const metadata = { title: "Content Calendar" };

export default async function ContentCalendarPage() {
  const { ctx } = await pageSession();
  const campaigns = await load(listCampaigns(ctx));
  const content = await load(listContent(ctx));
  const messages = await load(listMessages(ctx, undefined, 50));
  const experiments = await load(listExperiments(ctx));

  return (
    <>
      <PageHeader
        title="Content & Campaign Calendar"
        description="Schedule visibility across content assets, active campaign sequence steps, and A/B experiments."
      />
      <div className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Content Pipeline">
            {content.length ? (
              <Table
                caption="Content pipeline"
                head={["Title", "Service", "Persona", "Status", "Updated"]}
                rows={content.map((c) => [
                  <Link key="t" className="link" href={`/app/content/${c.asset.id}`}>{c.asset.title}</Link>,
                  c.serviceName,
                  c.asset.persona ?? "General",
                  <Status key="s" value={c.asset.status} />,
                  dateTime(c.asset.updatedAt),
                ])}
              />
            ) : <Empty title="No content assets yet" />}
          </Card>

          <Card title="Campaign Schedule & Windows">
            {campaigns.length ? (
              <Table
                caption="Campaign schedule"
                head={["Campaign", "Markets", "Send Window", "Steps", "Status"]}
                rows={campaigns.map((c) => [
                  <Link key="n" className="link" href={`/app/campaigns/${c.campaign.id}`}>{c.campaign.name}</Link>,
                  c.campaign.channelConfig.markets.join(", "),
                  `${c.campaign.channelConfig.sendWindowStartHour}:00–${c.campaign.channelConfig.sendWindowEndHour}:00`,
                  `${c.campaign.channelConfig.steps.length} step(s)`,
                  <Status key="s" value={c.campaign.status} />,
                ])}
              />
            ) : <Empty title="No campaigns scheduled" />}
          </Card>
        </div>

        <Card title="Upcoming & Recent Scheduled Messages">
          {messages.length ? (
            <Table
              caption="Scheduled outreach"
              head={["Scheduled", "Campaign", "Step", "Account", "Status"]}
              rows={messages.slice(0, 25).map((m) => [
                dateTime(m.message.scheduledAt),
                <Link key="c" className="link" href={`/app/outreach/${m.message.campaignId}`}>{m.campaignName}</Link>,
                `Step ${m.message.stepNumber}`,
                m.accountName,
                <Status key="s" value={m.message.status} />,
              ])}
            />
          ) : <Empty title="No scheduled outreach messages" />}
        </Card>

        {experiments.length > 0 && (
          <Card title="Active Experiments">
            <Table
              caption="Experiments"
              head={["Experiment", "Campaign", "Primary KPI", "Status"]}
              rows={experiments.map((e) => [
                e.experiment.name,
                e.campaignName,
                <Badge key="k">{human(e.experiment.primaryKpi)}</Badge>,
                <Status key="s" value={e.experiment.status} />,
              ])}
            />
          </Card>
        )}
      </div>
    </>
  );
}
