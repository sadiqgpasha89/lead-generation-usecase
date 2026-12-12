import { SettingsNav } from "@/components/settings-nav";
import { WaterfallEditor } from "@/components/waterfall-editor";
import { ActionButton, ApiForm } from "@/components/client";
import { Card, Empty, Facts, PageHeader } from "@/components/ui";
import { getBudget } from "@/modules/enrichment/budget";
import { getFirmographicWaterfall } from "@/modules/enrichment/firmographics";
import { countStale } from "@/modules/enrichment/reverify";
import { STALE_VERIFICATION_DAYS } from "@/modules/quality/service";
import { load, pageSession } from "@/lib/page";
import { DEFAULT_MAX_COST_USD, getWaterfall, TARGET_USABLE_CONTACTS } from "@/modules/enrichment/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Enrichment waterfall" };

export default async function EnrichmentSettings() {
  const { ctx } = await pageSession();
  const steps = await load(getWaterfall(ctx));
  const firmo = await load(getFirmographicWaterfall(ctx));
  const budget = await load(getBudget(ctx));
  const stale = await load(countStale(ctx.organizationId));
  const manage = can(ctx.role, "integration:manage");
  return (
    <>
      <PageHeader title="Enrichment waterfall" description="Providers are tried top to bottom. A run stops when an account has enough verified contacts or its budget is spent." />
      <SettingsNav />
      <Card title="Provider order">
        {steps.length ? <WaterfallEditor initial={steps} canEdit={can(ctx.role, "integration:manage")} /> : <Empty title="No contact provider configured">Set DATA_PROVIDER_URL (and DATA_PROVIDER_API_KEY) for a licensed provider. Nothing is fetched until one is configured.</Empty>}
        <p className="mt-4 text-sm text-slate-600">Stop target: {TARGET_USABLE_CONTACTS} contacts with a business email that is verified or provider-reported. Budget per account run: ${DEFAULT_MAX_COST_USD.toFixed(2)}. Imported contacts still need a reviewed lawful basis before any outreach.</p>
      </Card>
      <div className="mt-4 space-y-4">
        <Card title="Company data (firmographics)">
          {firmo.length ? <WaterfallEditor initial={firmo} canEdit={can(ctx.role, "integration:manage")} endpoint="enrichment/firmographic-waterfall" /> : <Empty title="No firmographic provider configured">A licensed provider must implement POST /accounts/firmographics (see docs/enrichment.md). Nothing is fetched until one is configured.</Empty>}
          <p className="mt-4 text-sm text-slate-600">Runs before contact enrichment. Fills only fields that are still empty (industry, size band, country, technologies); existing values are never overwritten and every accepted record keeps its provider, time and confidence. Shares the spend limits below.</p>
        </Card>
        <Card title="Spend limits" actions={manage ? <ApiForm small trigger="Change limits" endpoint="enrichment/budget" success="Limits saved." fields={[
          { name: "perRunUsd", label: "Per account run (USD)", type: "number", required: true, value: budget.perRunUsd }, { name: "dailyUsd", label: "Per day, all runs (USD, 0 switches paid enrichment off)", type: "number", required: true, value: budget.dailyUsd },
          { name: "autoReverify", label: "Re-verify stale contacts automatically (uses the daily limit)", type: "checkbox", value: budget.autoReverify }, { name: "reason", label: "Reason", required: true },
        ]} /> : undefined}>
          <Facts items={[["Per account run", `$${budget.perRunUsd.toFixed(2)}`], ["Per day (resets 00:00 UTC)", `$${budget.dailyUsd.toFixed(2)}`], ["Spent today", `$${budget.spentTodayUsd.toFixed(4)}`], ["Remaining today", `$${budget.remainingTodayUsd.toFixed(2)}`]]} />
        </Card>
        <Card title="Re-verification" actions={manage ? <ActionButton small label="Re-verify now" endpoint="enrichment/reverify" success="Re-verification finished." confirm="Check up to 50 stale email addresses with the verification provider? This spends from today's limit." /> : undefined}>
          <p className="text-sm text-slate-600">{stale} contact email{stale === 1 ? " is" : "s are"} older than {STALE_VERIFICATION_DAYS} days since the last check. {budget.autoReverify ? "The daily maintenance run re-checks up to 50 of them, oldest first." : "Automatic re-verification is off."} Addresses found invalid stop counting as usable; inconclusive results change nothing.</p>
        </Card>
      </div>
    </>
  );
}
