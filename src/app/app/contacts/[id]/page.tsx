import Link from "next/link";
import { ActionButton, ApiForm } from "@/components/client";
import { country, options } from "@/components/domain";
import { Badge, Card, date, dateTime, Facts, human, PageHeader, percent, Status, Table } from "@/components/ui";
import { verificationEnum } from "@/db/schema";
import { load, pageSession, requireId } from "@/lib/page";
import { getContact } from "@/modules/contacts/service";
import { can } from "@/modules/governance/permissions";

export default async function Contact({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await pageSession();
  const id = requireId((await params).id);
  const d = await load(getContact(ctx, id));
  const c = d.contact;
  return (
    <>
      <PageHeader title={c.fullName} crumbs={[["Contacts", "/app/contacts"]]} description={c.jobTitle ?? "Role unknown"}>
        {can(ctx.role, "contact:write") && <ApiForm trigger="Update verification" endpoint={`contacts/${id}/verification`} fields={[{ name: "status", label: "Status", type: "select", required: true, options: options(verificationEnum.enumValues), value: c.verificationStatus }, { name: "reason", label: "Reason", required: true }]} />}
        {can(ctx.role, "campaign:approve") && <ApiForm trigger="Record lawful basis" endpoint={`contacts/${id}/basis`} fields={[{ name: "marketCode", label: "Market code", required: true, value: c.countryCode ?? "" }, { name: "basisType", label: "Basis", type: "select", required: true, options: [["consent", "Consent"], ["legitimate_interest_reviewed", "Legitimate interest (reviewed)"], ["existing_relationship", "Existing relationship"]] }, { name: "sourceReference", label: "Evidence or approval reference", required: true }]} />}
        {can(ctx.role, "suppression:write") && !d.suppressed && <ApiForm trigger="Suppress" endpoint="suppressions" extra={{ contactId: id }} fields={[{ name: "reason", label: "Reason", required: true }]} />}
        {can(ctx.role, "privacy:erase") && <a className="btn" href={`/api/v1/contacts/${id}/export`}>Export data (JSON)</a>}
        {can(ctx.role, "privacy:erase") && <ActionButton variant="danger" label="Erase personal data" endpoint={`contacts/${id}/erase`} reason confirm="Permanently removes personal data. A hashed opt-out is kept so this person is not contacted again. This cannot be undone." redirectTo="/app/contacts" />}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Details">
          <Facts items={[["Email", c.businessEmail ?? "None recorded"], ["Market", country(c.countryCode)], ["Seniority", c.seniority ? human(c.seniority) : null], ["Verification", <Status key="v" value={c.verificationStatus} />], ["Confidence", percent(c.confidence)], ["Last verified", date(c.lastVerifiedAt)], ["Accounts", d.accounts.map((a) => <Link key={a.id} className="link mr-2" href={`/app/accounts/${a.id}`}>{a.name}</Link>)]]} />
        </Card>
        <Card title="Outreach eligibility">
          {d.reasons.length ? <><Badge tone="bad">Not eligible</Badge><ul className="mt-2 list-disc pl-5 text-sm">{d.reasons.map((r) => <li key={r.code}>{r.message}</li>)}</ul></> : <><Badge tone="good">Eligible at contact level</Badge><p className="mt-2 text-sm">Campaign approval, caps, timing and suppression are checked again immediately before each send.</p></>}
          <h3 className="mb-1 mt-3 text-sm font-semibold">Lawful-basis records</h3>
          <Table caption="Basis records" empty="Unknown eligibility: no reviewed basis recorded." head={["Market", "Basis", "Reference", "Review"]} rows={d.basis.map((b) => [b.marketCode, human(b.basisType), b.sourceReference ?? "—", <Status key="s" value={b.reviewStatus} />])} />
        </Card>
        <Card title="Provenance"><Table caption="Sources" head={["Provider", "Usage note", "Retrieved"]} rows={d.sources.map((s) => [s.provider, s.usageNote ?? "—", dateTime(s.retrievedAt)])} /></Card>
        <Card title="Outreach history"><Table caption="Messages" head={["Campaign", "Step", "Status", "Sent"]} rows={d.history.map((h) => [h.campaignName, h.step, <Status key="s" value={h.status} />, dateTime(h.sentAt)])} /></Card>
      </div>
    </>
  );
}
