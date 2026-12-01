import { auditLogs } from "@/db/schema";
import type { Tx } from "@/db/tenant";
import { currentCorrelationId } from "@/lib/correlation";
import { redact } from "@/lib/logger";

export type Actor = { organizationId: string; userId?: string | null; requestId?: string; actorType?: "user" | "system" | "agent" | "provider" | "recipient" };

export type AuditEntry = {
  action: string;
  objectType?: string;
  objectId?: string;
  reason?: string;
  outcome?: "success" | "blocked" | "failure";
  details?: Record<string, unknown>;
};

/** Append-only: the application role has no UPDATE or DELETE grant on audit_logs. Call inside the same transaction as the change. */
export async function audit(tx: Tx, actor: Actor, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLogs).values({
    organizationId: actor.organizationId,
    actorUserId: actor.userId ?? null,
    actorType: actor.actorType ?? (actor.userId ? "user" : "system"),
    requestId: actor.requestId ?? currentCorrelationId(),
    action: entry.action,
    objectType: entry.objectType,
    objectId: entry.objectId,
    outcome: entry.outcome ?? "success",
    reason: entry.reason?.slice(0, 500),
    details: entry.details ? (redact(entry.details) as Record<string, unknown>) : undefined,
  });
}
