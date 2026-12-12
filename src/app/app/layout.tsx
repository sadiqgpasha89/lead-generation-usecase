import Link from "next/link";
import type { ReactNode } from "react";
import { ActionButton, NavLink, OrgSwitcher, SignOut } from "@/components/client";
import { Badge, human } from "@/components/ui";
import { env } from "@/lib/env";
import { pageSession } from "@/lib/page";
import { pendingApprovalCount } from "@/modules/campaigns/service";
import { can, type Permission } from "@/modules/governance/permissions";

const NAV: [string, [string, string, Permission?][]][] = [
  ["Overview", [["/app/overview", "Overview"], ["/app/analytics", "Analytics"]]],
  ["Intelligence", [["/app/market-intelligence", "Market Intelligence"], ["/app/search", "Advanced Search"], ["/app/discovery", "Account Discovery"], ["/app/audiences", "Audiences"], ["/app/workflows", "Workflows"], ["/app/crm", "CRM (HubSpot)"], ["/app/intent", "Intent & Topics"], ["/app/abm", "ABM & Forecast"], ["/app/icp", "ICP Builder"], ["/app/accounts", "Accounts"], ["/app/contacts", "Contacts"], ["/app/data-quality", "Data Quality"], ["/app/signals", "Signals"], ["/app/leads", "Leads"]]],
  ["Campaigns", [["/app/campaigns", "Campaigns"], ["/app/journeys", "Campaign Journeys"], ["/app/content", "Content Studio"], ["/app/content/calendar", "Content Calendar"], ["/app/approvals", "Approvals"], ["/app/outreach", "Outreach"], ["/app/knowledge-base", "Knowledge Base"]]],
  ["Sales", [["/app/inbound", "Inbound & Chat"], ["/app/inbox", "Engagement Inbox"], ["/app/sales/pipeline", "Sales Pipeline"], ["/app/meetings", "Meetings"]]],
  ["Operations", [["/app/agents", "Agent Runs", "agent:read"], ["/app/operations", "Operations & Alerts", "agent:read"], ["/app/integrations", "Integrations"]]],
  ["Admin", [["/app/settings/organization", "Settings"], ["/app/settings/users", "Users", "user:manage"], ["/app/settings/policies", "Policies"], ["/app/settings/audit", "Audit Logs", "audit:read"]]],
];

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await pageSession();
  const { ctx, organization } = session;
  const pending = await pendingApprovalCount(ctx);
  const paused = organization.settings.outboundPaused;
  const nav = (
    <nav aria-label="Main" className="space-y-4">
      {NAV.map(([group, items]) => (
        <div key={group}>
          <p className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{group}</p>
          {items.filter(([, , p]) => !p || can(ctx.role, p)).map(([href, label]) => <NavLink key={href} href={href}>{label}</NavLink>)}
        </div>
      ))}
    </nav>
  );
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[15rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-white focus:p-2">Skip to content</a>
      <aside className="hidden bg-slate-900 p-3 lg:block">
        <p className="mb-5 px-2.5 text-base font-semibold text-white">KAN Growth Engine</p>
        {nav}
      </aside>
      <div className="min-w-0">
        {organization.settings.demo && <p className="bg-amber-300 px-4 py-1 text-center text-xs font-semibold text-slate-900">DEMO DATA: every company, person, signal and result shown is fictional. Email is simulated.</p>}
        {paused && <p role="status" className="bg-red-700 px-4 py-1.5 text-center text-sm font-semibold text-white">Outbound paused: {organization.settings.outboundPauseReason ?? "kill switch active"}</p>}
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2">
          <details className="relative lg:hidden">
            <summary className="btn cursor-pointer">Menu</summary>
            <div className="absolute left-0 z-40 mt-2 max-h-[75vh] w-60 overflow-y-auto rounded-lg bg-slate-900 p-3 shadow-xl">{nav}</div>
          </details>
          <OrgSwitcher current={organization.id} options={session.organizations} />
          <Badge tone="info">{env().APP_ENV}</Badge>
          <form action="/app/accounts" method="get" role="search" className="min-w-40 flex-1 sm:max-w-xs"><input name="q" aria-label="Search accounts" placeholder="Search accounts…" className="input" /></form>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            {!paused && can(ctx.role, "outbound:pause") && <ActionButton small variant="danger" label="Pause outbound" endpoint="system/outbound/pause" reason confirm="Stops every queued and future send for this organization." />}
            {paused && can(ctx.role, "outbound:resume") && <ActionButton small variant="primary" label="Resume outbound" endpoint="system/outbound/resume" reason confirm="Sending resumes for approved, active campaigns." />}
            <Link href="/app/approvals" className="text-sm font-medium hover:underline">Approvals <Badge tone={pending ? "warn" : "neutral"}>{pending}</Badge></Link>
            <span className="text-right text-xs leading-tight"><span className="block font-medium">{session.user.name}</span><span className="text-slate-600">{human(ctx.role)}</span></span>
            <SignOut />
          </div>
        </div>
        <main id="main" className="mx-auto max-w-7xl p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
