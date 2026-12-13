import Link from "next/link";
import type { ReactNode } from "react";
import { ActionButton, MobileNav, NavLink, OrgSwitcher, SignOut } from "@/components/client";
import { Icon, LogoMark, type IconName } from "@/components/icons";
import { Badge, human } from "@/components/ui";
import { env } from "@/lib/env";
import { pageSession } from "@/lib/page";
import { pendingApprovalCount } from "@/modules/campaigns/service";
import { can, type Permission } from "@/modules/governance/permissions";

type Item = [href: string, label: string, icon: IconName, permission?: Permission];
const NAV: [string, Item[]][] = [
  ["Overview", [["/app/overview", "Overview", "home"], ["/app/analytics", "Analytics", "chart"]]],
  ["Intelligence", [["/app/market-intelligence", "Market Intelligence", "globe"], ["/app/search", "Advanced Search", "search"], ["/app/discovery", "Account Discovery", "compass"], ["/app/audiences", "Audiences", "users"], ["/app/workflows", "Workflows", "flow"], ["/app/crm", "CRM (HubSpot)", "link"], ["/app/intent", "Intent & Topics", "radar"], ["/app/abm", "ABM & Forecast", "target"], ["/app/icp", "ICP Builder", "sliders"], ["/app/accounts", "Accounts", "building"], ["/app/contacts", "Contacts", "contact"], ["/app/data-quality", "Data Quality", "shield"], ["/app/signals", "Signals", "bolt"], ["/app/leads", "Leads", "star"]]],
  ["Campaigns", [["/app/campaigns", "Campaigns", "megaphone"], ["/app/journeys", "Campaign Journeys", "route"], ["/app/content", "Content Studio", "pen"], ["/app/content/calendar", "Content Calendar", "calendar"], ["/app/approvals", "Approvals", "check"], ["/app/outreach", "Outreach", "send"], ["/app/knowledge-base", "Knowledge Base", "book"]]],
  ["Sales", [["/app/inbound", "Inbound & Chat", "chat"], ["/app/inbox", "Engagement Inbox", "inbox"], ["/app/sales/pipeline", "Sales Pipeline", "funnel"], ["/app/meetings", "Meetings", "video"]]],
  ["Operations", [["/app/agents", "Agent Runs", "cpu", "agent:read"], ["/app/operations", "Operations & Alerts", "pulse", "agent:read"], ["/app/integrations", "Integrations", "plug"]]],
  ["Admin", [["/app/settings/organization", "Settings", "gear"], ["/app/settings/users", "Users", "key", "user:manage"], ["/app/settings/policies", "Policies", "shield"], ["/app/settings/audit", "Audit Logs", "scroll", "audit:read"]]],
];
const ALL_HREFS = NAV.flatMap(([, items]) => items.map(([href]) => href));
const initials = (name: string): string => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await pageSession();
  const { ctx, organization } = session;
  const pending = await pendingApprovalCount(ctx);
  const paused = organization.settings.outboundPaused;
  const appEnv = env().APP_ENV;
  const publicDemo = env().PUBLIC_DEMO;
  const nav = (
    <nav aria-label="Main" className="space-y-5">
      {NAV.map(([group, items]) => {
        const visible = items.filter(([, , , p]) => !p || can(ctx.role, p));
        if (!visible.length) return null;
        return (
          <div key={group}>
            <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">{group}</p>
            <div className="space-y-0.5">
              {visible.map(([href, label, icon]) => <NavLink key={href} href={href} others={ALL_HREFS} icon={<Icon name={icon} />}>{label}{href === "/app/approvals" && pending > 0 ? <span className="ml-2 rounded-full bg-amber-400 px-1.5 text-[10px] font-semibold text-slate-950">{pending}</span> : null}</NavLink>)}
            </div>
          </div>
        );
      })}
    </nav>
  );
  const brand = (
    <Link href="/app/overview" className="flex items-center gap-2.5 rounded-lg px-1.5 py-1">
      <LogoMark />
      <span className="leading-tight"><span className="block text-sm font-semibold text-white">KAN Growth Engine</span><span className="block text-[11px] text-slate-400">Account intelligence</span></span>
    </Link>
  );
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[16rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-md focus:bg-white focus:p-2 focus:shadow">Skip to content</a>
      <aside className="sticky top-0 hidden h-screen flex-col border-r border-slate-800 bg-slate-950 lg:flex">
        <div className="border-b border-white/5 px-3 py-4">{brand}</div>
        <div className="flex-1 overflow-y-auto px-3 py-4 [scrollbar-color:#334155_transparent] [scrollbar-width:thin]">{nav}</div>
        <div className="border-t border-white/5 px-4 py-3 text-[11px] text-slate-500">Environment: <span className="font-medium text-slate-300">{appEnv}</span>{organization.settings.demo ? " · demo data" : ""}</div>
      </aside>
      <div className="min-w-0">
        {organization.settings.demo && <p className="bg-amber-300 px-4 py-1 text-center text-xs font-semibold text-slate-900">DEMO DATA: every company, person, signal and result shown is fictional. Email is simulated.{publicDemo ? " Security and integration settings are locked in this public demo." : ""}</p>}
        {paused && <p role="status" className="bg-red-700 px-4 py-1.5 text-center text-sm font-semibold text-white">Outbound paused: {organization.settings.outboundPauseReason ?? "kill switch active"}</p>}
        <div className="z-30 flex flex-wrap items-center gap-3 lg:sticky lg:top-0 border-b border-slate-200 bg-white/85 px-4 py-2.5 backdrop-blur supports-[backdrop-filter]:bg-white/75 lg:px-6">
          <MobileNav><div className="mb-4">{brand}</div>{nav}</MobileNav>
          <OrgSwitcher current={organization.id} options={session.organizations} />
          <form action="/app/accounts" method="get" role="search" className="relative min-w-40 flex-1 sm:max-w-sm">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-400"><Icon name="search" /></span>
            <input name="q" aria-label="Search accounts" placeholder="Search accounts by name or domain…" className="input pl-9" />
          </form>
          <div className="ml-auto flex flex-wrap items-center gap-2 sm:gap-3">
            {!paused && !publicDemo && can(ctx.role, "outbound:pause") && <ActionButton small variant="danger" label="Pause outbound" endpoint="system/outbound/pause" reason confirm="Stops every queued and future send for this organization." />}
            {paused && !publicDemo && can(ctx.role, "outbound:resume") && <ActionButton small variant="primary" label="Resume outbound" endpoint="system/outbound/resume" reason confirm="Sending resumes for approved, active campaigns." />}
            <Link href="/app/approvals" className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100">Approvals <Badge tone={pending ? "warn" : "neutral"}>{pending}</Badge></Link>
            <span className="hidden h-6 w-px bg-slate-200 sm:block" aria-hidden="true" />
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-full bg-gradient-to-br from-indigo-500 to-sky-500 text-xs font-semibold text-white">{initials(session.user.name)}</span>
              <span className="hidden text-xs leading-tight sm:block"><span className="block font-medium text-slate-900">{session.user.name}</span><span className="text-slate-600">{human(ctx.role)}</span></span>
            </span>
            <SignOut />
          </div>
        </div>
        <main id="main" className="mx-auto max-w-7xl p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
