import { eq, sql } from "drizzle-orm";
import { closeDatabase, database, systemDb } from "@/db/client";
import { accounts, auditLogs, deadLetterJobs, operationalAlerts, organizations } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken } from "@/lib/crypto";

if (!process.env.DATABASE_URL) process.env.PGLITE_DIR = "memory://";

/**
 * Verifies PostgreSQL Row Level Security (RLS) under role `kan_app`.
 * Safe to run against staging/hosted PostgreSQL or local PGlite: creates two ephemeral test orgs and deletes them on exit.
 */
async function main() {
  await database().migrate();
  const db = systemDb();
  const slugA = `rls-check-a-${randomToken(6)}`;
  const slugB = `rls-check-b-${randomToken(6)}`;
  const defaults = {
    outboundPaused: true, demo: false, allowSelfApproval: false, dailySendCap: 10,
    contactFrequencyCapPerWeek: 1, allowedMarkets: ["IN"], senderName: "RLS Check",
    senderEmail: "rls@example.invalid", senderVerified: false, postalFooter: "RLS Verification Org",
    replyRetentionDays: 90,
  };
  const [orgA] = await db.insert(organizations).values({ name: "RLS Check A", slug: slugA, settings: defaults }).returning();
  const [orgB] = await db.insert(organizations).values({ name: "RLS Check B", slug: slugB, settings: defaults }).returning();

  try {
    await withTenant(orgA!.id, async (tx) => {
      await tx.insert(accounts).values({ organizationId: orgA!.id, legalName: "Tenant A Corp", normalizedName: "tenant a corp" });
      await tx.insert(operationalAlerts).values({ organizationId: orgA!.id, category: "security", title: "A Alert", message: "Isolated" });
      await tx.insert(deadLetterJobs).values({ organizationId: orgA!.id, jobType: "workflow", jobKey: "k-a", errorCode: "E", errorMessage: "msg" });
      await tx.insert(auditLogs).values({ organizationId: orgA!.id, action: "rls.check", actorType: "system" });
    });

    const checks: [string, () => Promise<boolean>][] = [
      ["cross-tenant accounts select blocked", async () => (await withTenant(orgB!.id, (tx) => tx.select().from(accounts))).length === 0],
      ["cross-tenant alerts select blocked", async () => (await withTenant(orgB!.id, (tx) => tx.select().from(operationalAlerts))).length === 0],
      ["cross-tenant dlq select blocked", async () => (await withTenant(orgB!.id, (tx) => tx.select().from(deadLetterJobs))).length === 0],
      ["cross-tenant insert rejected by WITH CHECK", async () => {
        try {
          await withTenant(orgB!.id, (tx) => tx.insert(accounts).values({ organizationId: orgA!.id, legalName: "Spoof", normalizedName: "spoof" }));
          return false;
        } catch {
          return true;
        }
      }],
      ["audit_logs delete rejected for kan_app", async () => {
        try {
          await withTenant(orgA!.id, (tx) => tx.execute(sql`delete from audit_logs where organization_id = ${orgA!.id}`));
          return false;
        } catch {
          return true;
        }
      }],
    ];

    let failed = 0;
    for (const [name, fn] of checks) {
      const ok = await fn();
      if (!ok) failed++;
      console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    }
    if (failed) process.exitCode = 1;
  } finally {
    await db.delete(organizations).where(eq(organizations.id, orgA!.id));
    await db.delete(organizations).where(eq(organizations.id, orgB!.id));
    await closeDatabase();
  }
}

await main();
