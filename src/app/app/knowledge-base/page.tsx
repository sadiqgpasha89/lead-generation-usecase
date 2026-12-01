import { ActionButton, ApiForm, type Field } from "@/components/client";
import { KnowledgeSearchBox } from "@/components/knowledge-search";
import { Badge, Card, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listKnowledge, serviceCatalogue } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";

export const metadata = { title: "Knowledge Base" };

export default async function Knowledge() {
  const { ctx } = await pageSession();
  const assets = await load(listKnowledge(ctx));
  const services = await load(serviceCatalogue(ctx));
  const write = can(ctx.role, "catalogue:write");
  const approve = can(ctx.role, "knowledge:approve");
  const serviceFields = (s?: (typeof services)[number]): Field[] => [
    { name: "code", label: "Code", required: true, value: s?.service.code }, { name: "name", label: "Name", required: true, value: s?.service.name }, { name: "description", label: "Description", type: "textarea", value: s?.service.description ?? "" },
    { name: "claims", label: "Claims (one per line)", type: "lines", value: s?.version.approvedClaims.map((c) => c.text), help: "Only claims the service owner can substantiate." }, { name: "prohibitedClaims", label: "Prohibited wording", type: "lines", value: s?.version.prohibitedClaims },
    { name: "valuePropositions", label: "Value propositions", type: "lines", value: s?.service.config.valuePropositions }, { name: "industries", label: "Industries", type: "codes", value: s?.service.config.industries },
    { name: "personas", label: "Personas", type: "codes", value: s?.service.config.personas }, { name: "geographies", label: "Geographies", type: "codes", value: s?.service.config.geographies }, { name: "restrictions", label: "Campaign restrictions", type: "lines", value: s?.service.config.restrictions },
  ];
  return (
    <>
      <PageHeader title="Knowledge Base" description="The service catalogue, claim library and approved reference material that content generation is allowed to use.">
        {write && <ApiForm primary trigger="Add service" endpoint="services" fields={serviceFields()} />}
        {can(ctx.role, "content:write") && <ApiForm trigger="Add knowledge asset" endpoint="knowledge" fields={[
          { name: "title", label: "Title", required: true },
          { name: "assetType", label: "Type", type: "select", required: true, options: [
            ["capability", "Capability"], ["proof_point", "Proof point"], ["case_study", "Case study"],
            ["playbook", "Industry playbook"], ["faq", "FAQ"], ["objection_handling", "Objection handling"],
            ["pricing_guidance", "Pricing guidance (restricted)"], ["brand_voice", "Brand voice"], ["policy", "Policy"],
          ] },
          { name: "serviceOfferingId", label: "Service (optional)", type: "select", options: services.map((s) => [s.service.id, s.service.name]) },
          { name: "industry", label: "Industry (optional)" },
          { name: "accessLevel", label: "Access level", type: "select", options: [["workspace", "Workspace"], ["restricted", "Restricted (Managers/Admin)"]] },
          { name: "body", label: "Content (automatically chunked & indexed)", type: "textarea", required: true },
          { name: "sourceUrl", label: "Source URL", type: "url" },
        ]} />}
      </PageHeader>
      <div className="space-y-4">
        <KnowledgeSearchBox services={services.map((s) => [s.service.id, s.service.name])} />
        <div className="grid gap-4 md:grid-cols-2">{services.map((s) => (
          <Card key={s.service.id} title={s.service.name} actions={<>
            <Status value={s.service.status} />
            {write && <ApiForm small trigger="Edit" endpoint={`services/${s.service.id}`} fields={serviceFields(s)} />}
            {approve && s.service.status === "draft" && <ActionButton small variant="primary" label="Approve claims" endpoint={`services/${s.service.id}/approve`} confirm="Confirm that the service owner can substantiate every claim in this version." />}
            {write && s.service.status !== "archived" && <ActionButton small label="Archive" endpoint={`services/${s.service.id}/archive`} confirm="Archived services cannot be used in new campaigns." />}
          </>}>
            <p className="text-sm">{s.service.description}</p>
            {s.service.config.validationStatus === "draft_requires_kan_owner_validation" && <p className="mt-2"><Badge tone="warn">Draft taxonomy: requires KAN owner validation</Badge></p>}
            <h3 className="mt-2 text-xs font-semibold uppercase text-slate-600">{s.version.approvedAt ? "Approved claims" : "Proposed claims (not usable yet)"} · v{s.version.version}</h3>
            <ul className="list-disc pl-5 text-sm">{s.version.approvedClaims.map((c) => <li key={c.id}>{c.text}</li>)}</ul>
          </Card>
        ))}</div>
        <Card title="Knowledge assets">
          <Table caption="Assets" head={["Title", "Type", "Service", "Content", "Status", ""]} rows={assets.map((a) => [a.asset.title, a.asset.assetType.replace("_", " "), a.serviceName ?? "All", <span key="b" className="line-clamp-3">{a.asset.body}</span>, <Status key="s" value={a.asset.status} />, approve && a.asset.status !== "approved" ? <ActionButton key="a" small label="Approve" endpoint={`knowledge/${a.asset.id}/approve`} /> : ""])} />
        </Card>
      </div>
    </>
  );
}
