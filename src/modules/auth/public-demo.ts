import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import type { Role } from "@/modules/governance/permissions";

/** Fictional roles a visitor can enter with one click on a demo deployment (sales rep shares the sales manager view). */
export const DEMO_ROLES: [Role, string, string][] = [
  ["owner", "Owner", "Full workspace, settings and audit"],
  ["marketing_manager", "Marketing manager", "Approves campaigns and content"],
  ["marketer", "Marketer", "Builds audiences, drafts campaigns"],
  ["sales_manager", "Sales manager", "Pipeline, meetings and hand-offs"],
  ["analyst", "Analyst", "Read-only analytics and exports"],
  ["auditor", "Auditor", "Read-only, including audit logs"],
];

export const demoLogin = (role: Role): string => `${role.replaceAll("_", ".")}@demo.example`;

/**
 * Changes a public visitor must not make: who can sign in, how, which outside systems the server calls,
 * and organization-wide security, privacy and retention rules. Everything else in the fictional workspace stays usable.
 */
const LOCKED_PREFIXES = ["users", "settings", "integrations", "crm", "identity", "security", "mfa", "service-accounts", "privacy", "retention", "enrichment", "system"];

export function assertPublicDemoAllows(method: string, segments: string[]): void {
  if (method === "GET" || !env().PUBLIC_DEMO) return;
  const first = segments[0] ?? "";
  // Personal alert e-mail preferences stay editable; they only affect the visitor's own fictional account.
  if (first === "security" && segments.slice(1).join("/") === "alerts/email/mine") return;
  if (LOCKED_PREFIXES.includes(first)) throw new AppError("FORBIDDEN", "This setting is locked in the public demo. Everything else in the workspace can be explored.");
}

/** Auth-library paths a public visitor must not use: they would lock other visitors out of the shared demo logins. */
export const PUBLIC_DEMO_LOCKED_AUTH = new Set(["two-factor/enable", "two-factor/disable", "two-factor/generate-backup-codes"]);
