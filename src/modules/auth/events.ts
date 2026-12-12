import { eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { authEvents, authUser } from "@/db/schema";
import { emailHash } from "@/modules/governance/suppression";
import { log } from "@/lib/logger";

export type AuthEventKind = "sign_in_succeeded" | "sign_in_failed" | "session_ended_idle" | "session_ended_max_age";

/** Coarse network location: IPv4 /24 or IPv6 /48. Enough to spot a new place, not enough to identify a device. */
export function networkPrefix(forwardedFor: string | null | undefined): string | null {
  const ip = forwardedFor?.split(",")[0]?.trim();
  if (!ip) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return `${ip.split(".").slice(0, 3).join(".")}.0/24`;
  if (ip.includes(":")) return `${ip.split(":").slice(0, 3).join(":")}::/48`;
  return null;
}

/** Best effort: recording an event must never make a sign-in fail. */
export async function recordAuthEvent(e: { kind: AuthEventKind; authSubject?: string | null; email?: string | null; forwardedFor?: string | null; detail?: string }): Promise<void> {
  try {
    const db = systemDb();
    let subject = e.authSubject ?? null;
    if (!subject && e.email) subject = (await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, e.email.trim().toLowerCase())))[0]?.id ?? null;
    await db.insert(authEvents).values({ kind: e.kind, authSubject: subject, emailHash: e.email ? emailHash(e.email) : null, networkPrefix: networkPrefix(e.forwardedFor), detail: e.detail?.slice(0, 120) });
  } catch (error) {
    log.warn("auth event not recorded", { errorName: (error as Error).name });
  }
}
