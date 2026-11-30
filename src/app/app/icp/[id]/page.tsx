import { ActionButton, ApiForm } from "@/components/client";
import { country, icpFields, WEIGHTS } from "@/components/domain";
import { WeightsForm } from "@/components/icp-form";
import { Badge, Card, date, Facts, human, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession, requireId } from "@/lib/page";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";
import { getIcp } from "@/modules/icp/service";

export default async function Icp({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const { profile, current: v, versions, missing, matchingAccounts } = await load(getIcp(ctx, id));
  const services = await load(listServices(ctx));
  const write = can(ctx.role, "icp:write");
  const fields = { name: profile.name, serviceOfferingId: profile.serviceOfferingId, markets: v.markets, industries: v.industries, employeeBands: v.employeeBands, personas: v.personas, technologyIndicators: v.technologyIndicators, signalCategories: v.signalCategories, exclusions: v.exclusions };
  const list = (x: string[]) => x.join(", ") || "Not set";
  return (
    <>
      <PageHeader title={profile.name} crumbs={[["ICP Builder", "/app/icp"]]} description={<>Version {profile.currentVersion} <Status value={profile.status} /></>}>
        {write && <ApiForm trigger="Edit (new version)" endpoint={`icps/${id}`} extra={{ scoringWeights: v.scoringWeights }} fields={icpFields(services.map((s) => [s.id, s.name]), fields)} />}
        {write && profile.status !== "active" && <ActionButton variant="primary" label="Activate version" endpoint={`icps/${id}/activate`} confirm="This version will be used for scoring and new campaigns." />}
        {can(ctx.role, "agent:run") && profile.status === "active" && <ActionButton label="Discover accounts" endpoint={`icps/${id}/discover`} success="Discovery started. See Agent Runs." />}
      </PageHeader>
      {missing.length > 0 && <p role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm">Missing before activation: {missing.join(", ")}.</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Targeting">
          <Facts items={[["Service", services.find((s) => s.id === profile.serviceOfferingId)?.name], ["Markets", list(v.markets.map(country))], ["Industries", list(v.industries)], ["Employee bands", list(v.employeeBands)], ["Personas", list(v.personas)], ["Technology", list(v.technologyIndicators)], ["Signals", list(v.signalCategories.map(human))], ["Exclusions", list(v.exclusions)]]} />
          <p className="mt-3 text-sm"><Badge tone="info">{matchingAccounts}</Badge> accounts already in this workspace match market and industry. This is not a market-size estimate.</p>
        </Card>
        <Card title="Score weights">
          {write ? <WeightsForm id={id} profile={fields} weights={v.scoringWeights} labels={WEIGHTS} /> : <Facts items={WEIGHTS.map(([k, l]) => [l, v.scoringWeights[k]])} />}
        </Card>
        <Card title="Version history" className="lg:col-span-2">
          <Table caption="Versions" head={["Version", "Created", "Approved"]} rows={versions.map((x) => [`v${x.version}`, date(x.createdAt), x.approvedAt ? date(x.approvedAt) : "Not approved"])} />
        </Card>
      </div>
    </>
  );
}
