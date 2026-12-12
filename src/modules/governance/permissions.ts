import { ROLES } from "@/db/schema";
import { AppError } from "@/lib/errors";

export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "data:read", "analytics:read", "contact:read_pii", "export:create",
  "account:write", "contact:write", "signal:review", "icp:write", "catalogue:write", "knowledge:approve",
  "campaign:write", "campaign:submit", "campaign:approve", "campaign:activate", "campaign:pause",
  "content:write", "content:approve", "agent:run", "agent:read",
  "reply:review", "sales:write", "suppression:write",
  "outbound:pause", "outbound:resume", "privacy:erase",
  "audience:write", "intent:write", "workflow:manage", "crm:sync", "integration:manage", "settings:manage", "user:manage", "audit:read",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const READ: Permission[] = ["data:read", "analytics:read"];
const MARKETER: Permission[] = [
  ...READ, "contact:read_pii", "account:write", "contact:write", "signal:review", "campaign:write", "campaign:submit",
  "campaign:pause", "content:write", "agent:run", "agent:read", "reply:review", "suppression:write", "audience:write", "intent:write",
];
const SALES_REP: Permission[] = [...READ, "contact:read_pii", "sales:write", "reply:review", "suppression:write", "signal:review"];

const MATRIX: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS,
  marketing_manager: [...MARKETER, "icp:write", "catalogue:write", "knowledge:approve", "campaign:approve", "campaign:activate", "content:approve", "export:create", "outbound:pause", "workflow:manage", "crm:sync"],
  marketer: MARKETER,
  sales_manager: [...SALES_REP, "account:write", "contact:write", "export:create", "campaign:pause", "agent:read", "audience:write", "crm:sync"],
  sales_rep: SALES_REP,
  analyst: [...READ, "export:create", "agent:read"],
  auditor: [...READ, "audit:read", "agent:read"],
};

export const can = (role: Role, permission: Permission): boolean => MATRIX[role].includes(permission);

export type Ctx = { organizationId: string; userId: string; role: Role; requestId: string };

export function authorize(ctx: Ctx, permission: Permission): void {
  if (!can(ctx.role, permission)) throw new AppError("FORBIDDEN", "You do not have permission to perform this action.");
}
