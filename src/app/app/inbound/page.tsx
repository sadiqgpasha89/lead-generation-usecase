import Link from "next/link";
import { ActionButton, ApiForm } from "@/components/client";
import { QualificationChatConsole } from "@/components/inbound-chat";
import { Badge, Card, dateTime, Empty, human, PageHeader, Status, Table } from "@/components/ui";
import { load, pageSession } from "@/lib/page";
import { listServices } from "@/modules/catalogue/service";
import { can } from "@/modules/governance/permissions";
import { listChatSessions, listInboundForms, listInboundSubmissions } from "@/modules/inbound/service";

export const metadata = { title: "Inbound & Chat" };

export default async function InboundPage() {
  const { ctx } = await pageSession();
  const forms = await load(listInboundForms(ctx));
  const submissions = await load(listInboundSubmissions(ctx));
  const sessions = await load(listChatSessions(ctx));
  const services = await load(listServices(ctx));

  return (
    <>
      <PageHeader
        title="Inbound Lead Engine & Conversational Qualification"
        description="Capture consented inbound inquiries and webinar registrations, score and route by SLA, and qualify via a knowledge-grounded AI chatbot."
      >
        {can(ctx.role, "campaign:write") && (
          <ApiForm primary trigger="Create inbound form" endpoint="inbound/forms" fields={[
            { name: "name", label: "Form title", required: true },
            { name: "slug", label: "Public URL slug", required: true, help: "Accessible at /inbound/<slug>" },
            { name: "formType", label: "Type", type: "select", options: [["contact_us", "Contact us"], ["demo_request", "Demo request"], ["webinar", "Webinar registration"], ["partner_inquiry", "Partner inquiry"]] },
            { name: "serviceOfferingId", label: "Service line", type: "select", options: services.map((s) => [s.id, s.name]) },
            { name: "marketCode", label: "Default market (ISO)", value: "IN" },
          ]} />
        )}
      </PageHeader>
      <div className="space-y-6">
        <QualificationChatConsole services={services.map((s) => [s.id, s.name])} />

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Inbound Forms">
            {forms.length ? (
              <Table
                caption="Inbound forms"
                head={["Name", "Type", "Service", "Public Link", "State"]}
                rows={forms.map((f) => [
                  f.form.name,
                  human(f.form.formType),
                  f.serviceName ?? "Any",
                  <Link key="l" className="link text-xs" href={`/inbound/${f.form.slug}`}>/inbound/{f.form.slug}</Link>,
                  <Status key="s" value={f.form.active ? "active" : "paused"} />,
                ])}
              />
            ) : <Empty title="No inbound forms configured" />}
          </Card>

          <Card title="Chat Sessions">
            {sessions.length ? (
              <Table
                caption="Chat sessions"
                head={["Token", "Status", "Handoff reason", "Updated", ""]}
                rows={sessions.map((s) => [
                  <code key="t" className="text-xs">{s.sessionToken}</code>,
                  <Status key="st" value={s.status} />,
                  s.handoffReason ?? "—",
                  dateTime(s.updatedAt),
                  can(ctx.role, "privacy:erase") && s.status !== "deleted" ? (
                    <ActionButton key="del" small label="Erase" endpoint={`chat/sessions/${s.id}/delete`} confirm="Erase chat transcript for privacy compliance?" />
                  ) : "",
                ])}
              />
            ) : <Empty title="No chat sessions recorded" />}
          </Card>
        </div>

        <Card title="Inbound Submissions & Routing">
          {submissions.length ? (
            <Table
              caption="Inbound submissions"
              head={["Submitted", "Contact / Company", "Market", "Urgency", "Score", "SLA Due", "Status"]}
              rows={submissions.map((s) => [
                dateTime(s.submission.createdAt),
                <div key="c"><p className="font-medium">{s.submission.fullName}</p><p className="text-xs text-slate-600">{s.submission.companyName}</p></div>,
                s.submission.countryCode,
                human(s.submission.urgency),
                <Badge key="sc" tone={s.submission.score >= 70 ? "good" : "neutral"}>{s.submission.score}</Badge>,
                dateTime(s.submission.slaDueAt),
                <Status key="st" value={s.submission.status} />,
              ])}
            />
          ) : <Empty title="No inbound submissions yet" />}
        </Card>
      </div>
    </>
  );
}
