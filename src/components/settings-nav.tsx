import { NavLink } from "./client";

export function SettingsNav() {
  return (
    <nav aria-label="Settings sections" className="mb-4 flex flex-wrap gap-1 rounded-lg bg-slate-900 p-1">
      {[["organization", "Organization"], ["users", "Users"], ["policies", "Policies"], ["enrichment", "Enrichment"], ["security", "Security (2FA)"], ["identity", "Identity (SSO, SCIM)"], ["retention", "Data retention"], ["privacy", "Privacy requests"], ["api-keys", "API keys & MCP"], ["security-events", "Security events"], ["security-alerts", "Security alerts"], ["audit", "Audit log"]].map(([k, l]) => <NavLink key={k} href={`/app/settings/${k}`}>{l}</NavLink>)}
    </nav>
  );
}
