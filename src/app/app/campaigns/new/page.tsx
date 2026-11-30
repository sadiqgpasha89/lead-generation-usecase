import { CampaignForm } from "@/components/campaign-form";
import { PageHeader } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { campaignOptions } from "@/modules/campaigns/service";

export const metadata = { title: "New campaign" };

export default async function NewCampaign() {
  const { ctx } = await pageSession();
  const options = await load(campaignOptions(ctx));
  return (
    <>
      <PageHeader title="New campaign" crumbs={[["Campaigns", "/app/campaigns"]]} description="After saving, preview the audience and eligibility, then submit for approval." />
      <CampaignForm options={options} />
    </>
  );
}
