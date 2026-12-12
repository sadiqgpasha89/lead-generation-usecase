import { SettingsNav } from "@/components/settings-nav";
import { WaterfallEditor } from "@/components/waterfall-editor";
import { Card, Empty, PageHeader } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { DEFAULT_MAX_COST_USD, getWaterfall, TARGET_USABLE_CONTACTS } from "@/modules/enrichment/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Enrichment waterfall" };

export default async function EnrichmentSettings() {
  const { ctx } = await pageSession();
  const steps = await load(getWaterfall(ctx));
  return (
    <>
      <PageHeader title="Enrichment waterfall" description="Providers are tried top to bottom. A run stops when an account has enough verified contacts or its budget is spent." />
      <SettingsNav />
      <Card title="Provider order">
        {steps.length ? <WaterfallEditor initial={steps} canEdit={can(ctx.role, "integration:manage")} /> : <Empty title="No contact provider configured">Set DATA_PROVIDER_URL (and DATA_PROVIDER_API_KEY) for a licensed provider. Nothing is fetched until one is configured.</Empty>}
        <p className="mt-4 text-sm text-slate-600">Stop target: {TARGET_USABLE_CONTACTS} contacts with a business email that is verified or provider-reported. Budget per account run: ${DEFAULT_MAX_COST_USD.toFixed(2)}. Imported contacts still need a reviewed lawful basis before any outreach.</p>
      </Card>
    </>
  );
}
