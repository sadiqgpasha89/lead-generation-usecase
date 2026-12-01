import { DiscoveryHubClient } from "@/components/discovery-hub";
import { PageHeader } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listDiscoveryRuns, listDiscoverySearches, previewDiscoveryExecution } from "@/modules/discovery/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Account Discovery" };

export default async function DiscoveryPage() {
  const { ctx } = await pageSession();
  const searches = await load(listDiscoverySearches(ctx));
  const runs = await load(listDiscoveryRuns(ctx));
  const preview = previewDiscoveryExecution({
    markets: ["IN", "AE"], industries: [], employeeBands: [], technologies: [], signalCategories: [],
    keywords: [], excludeDomains: [], excludeExisting: true, limit: 20,
  });

  return (
    <>
      <PageHeader
        title="Account Discovery"
        description="Search configured discovery providers using natural language or structured filters, inspect provenance and missing fields, and deduplicate before import."
      />
      <DiscoveryHubClient
        initialSearches={searches}
        initialRuns={runs}
        initialPreview={preview}
        canRun={can(ctx.role, "agent:run")}
        canWrite={can(ctx.role, "account:write")}
      />
    </>
  );
}
