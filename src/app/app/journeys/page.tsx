import { JourneysStudioClient } from "@/components/journeys-studio";
import { PageHeader } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { accountQuery, listAccounts } from "@/modules/accounts/service";
import { listCampaigns } from "@/modules/campaigns/service";
import { listExperiments, listJourneys } from "@/modules/campaigns/journeys";
import { listContent } from "@/modules/content/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Campaign Journeys" };

export default async function JourneysPage() {
  const { ctx } = await pageSession();
  const { journeys, runs } = await load(listJourneys(ctx));
  const experiments = await load(listExperiments(ctx));
  const campaigns = await load(listCampaigns(ctx));
  const accounts = await load(listAccounts(ctx, accountQuery.parse({ limit: 30 })));
  const content = await load(listContent(ctx));

  return (
    <>
      <PageHeader
        title="Campaign Journeys & Experiments"
        description="Build multi-step conditional journeys, simulate them safely in test mode, and manage A/B experiment variants."
      />
      <JourneysStudioClient
        journeys={journeys}
        runs={runs}
        experiments={experiments}
        campaigns={campaigns.map((c) => [c.campaign.id, c.campaign.name])}
        accounts={accounts.rows.map((a) => [a.id, a.name])}
        assets={content.map((c) => [c.asset.id, c.asset.title])}
        canWrite={can(ctx.role, "campaign:write")}
      />
    </>
  );
}
