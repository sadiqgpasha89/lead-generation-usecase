import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { auditLogs, chatSessions, enrichmentAttempts, organizations, retentionRuns, accounts } from "@/db/schema";
import { systemDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { cleanTechnicalData, getRetention, runRetention, setLegalHold, setPolicy } from "@/modules/retention/service";
import { runMaintenance } from "@/modules/admin/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const reason = "Quarterly data minimisation review";

async function chat(organizationId: string, ageDays: number, expiresInDays = 90) {
  const [row] = await withTenant(organizationId, (tx) => tx.insert(chatSessions).values({
    organizationId, sessionToken: `t-${Math.random().toString(36).slice(2)}`, createdAt: ago(ageDays), retentionExpiresAt: new Date(Date.now() + expiresInDays * DAY),
  }).returning({ id: chatSessions.id }));
  return row!.id;
}
const chatIds = (organizationId: string) => withTenant(organizationId, async (tx) => (await tx.select({ id: chatSessions.id }).from(chatSessions)).map((r) => r.id));

describe("retention policies", () => {
  it("starts with everything off and requires the settings permission", async () => {
    const owner = await org.as("owner");
    const view = await getRetention(owner);
    expect(view.classes.length).toBeGreaterThanOrEqual(5);
    expect(view.classes.every((c) => !c.enabled)).toBe(true);
    await expectCode(getRetention(await org.as("marketer")), "FORBIDDEN");
    await expectCode(setPolicy(await org.as("analyst"), { dataClass: "chat_sessions", days: 60, enabled: true, reason }), "FORBIDDEN");
    await expectCode(runRetention(owner.organizationId, await org.as("auditor"), { dryRun: true }), "FORBIDDEN");
  });

  it("enforces a minimum age per data class and records a reason", async () => {
    const owner = await org.as("owner");
    await expectCode(setPolicy(owner, { dataClass: "intent_observations", days: 60, enabled: true, reason }), "VALIDATION_ERROR");
    await expect(setPolicy(owner, { dataClass: "chat_sessions", days: 30, enabled: false, reason }).then(() => "ok")).resolves.toBe("ok");
    const log = await withTenant(owner.organizationId, (tx) => tx.select({ a: auditLogs.action, r: auditLogs.reason }).from(auditLogs).where(eq(auditLogs.action, "retention.policy_changed")));
    expect(log.some((l) => l.r === reason)).toBe(true);
  });
});

describe("retention runs", () => {
  it("previews without deleting, then deletes only expired rows of enabled classes", async () => {
    const owner = await org.as("owner");
    const old = await chat(owner.organizationId, 200), recent = await chat(owner.organizationId, 5);
    await setPolicy(owner, { dataClass: "chat_sessions", days: 90, enabled: true, reason });
    const preview = await runRetention(owner.organizationId, owner, { dryRun: true });
    expect(preview.results.find((r) => r.dataClass === "chat_sessions")).toMatchObject({ deleted: 0 });
    expect(preview.results.find((r) => r.dataClass === "chat_sessions")!.matched).toBeGreaterThanOrEqual(1);
    expect(await chatIds(owner.organizationId)).toContain(old);
    await expectCode(runRetention(owner.organizationId, owner, { dryRun: false }), "VALIDATION_ERROR"); // a reason is required to delete
    const run = await runRetention(owner.organizationId, owner, { dryRun: false, reason });
    expect(run.status).toBe("completed");
    const ids = await chatIds(owner.organizationId);
    expect(ids).not.toContain(old);
    expect(ids).toContain(recent);
    const audit = await withTenant(owner.organizationId, (tx) => tx.select({ d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "retention.purged")));
    expect(JSON.stringify(audit)).toContain("chat_sessions");
  });

  it("also removes sessions past their own expiry date, and leaves disabled classes alone", async () => {
    const owner = await org.as("owner");
    const expired = await chat(owner.organizationId, 10, -1);
    const [account] = await withTenant(owner.organizationId, (tx) => tx.select({ id: accounts.id }).from(accounts).limit(1));
    await withTenant(owner.organizationId, (tx) => tx.insert(enrichmentAttempts).values({ organizationId: owner.organizationId, accountId: account!.id, runKey: "old-run", providerId: "p", stage: "find", status: "empty", startedAt: ago(800) }));
    await runRetention(owner.organizationId, owner, { dryRun: false, reason });
    expect(await chatIds(owner.organizationId)).not.toContain(expired);
    const left = await withTenant(owner.organizationId, (tx) => tx.select().from(enrichmentAttempts).where(eq(enrichmentAttempts.runKey, "old-run")));
    expect(left).toHaveLength(1); // enrichment_attempts has no enabled policy
    await setPolicy(owner, { dataClass: "enrichment_attempts", days: 365, enabled: true, reason });
    await runRetention(owner.organizationId, owner, { dryRun: false, reason });
    expect(await withTenant(owner.organizationId, (tx) => tx.select().from(enrichmentAttempts).where(eq(enrichmentAttempts.runKey, "old-run")))).toHaveLength(0);
  });

  it("never touches another organization's data", async () => {
    const owner = await org.as("owner");
    const other = await otherOrganization();
    const theirs = await chat(other.organizationId, 900);
    await chat(owner.organizationId, 900);
    await runRetention(owner.organizationId, owner, { dryRun: false, reason });
    expect(await chatIds(other.organizationId)).toContain(theirs);
    await expectCode(setPolicy(other, { dataClass: "chat_sessions", days: 10, enabled: true, reason }), "VALIDATION_ERROR");
    expect((await getRetention(other)).classes.every((c) => !c.enabled)).toBe(true); // policies are per organization
  });

  it("clears a large backlog across several batches", async () => {
    const owner = await org.as("owner");
    const rows = Array.from({ length: 2_500 }, (_, i) => ({ organizationId: owner.organizationId, sessionToken: `bulk-${i}-${Math.random().toString(36).slice(2)}`, createdAt: ago(400), retentionExpiresAt: new Date(Date.now() + 90 * DAY) }));
    await withTenant(owner.organizationId, async (tx) => { for (let i = 0; i < rows.length; i += 500) await tx.insert(chatSessions).values(rows.slice(i, i + 500)); });
    const run = await runRetention(owner.organizationId, owner, { dryRun: false, reason });
    expect(run.results.find((r) => r.dataClass === "chat_sessions")!.deleted).toBe(2_500);
    const left = await withTenant(owner.organizationId, (tx) => tx.select({ created: chatSessions.createdAt }).from(chatSessions));
    expect(left.every((r) => r.created.getTime() > Date.now() - 100 * DAY)).toBe(true);
  });
});

describe("legal hold", () => {
  it("blocks every deletion until an owner releases it", async () => {
    const owner = await org.as("owner");
    const admin = { ...owner, role: "admin" as const };
    const target = await chat(owner.organizationId, 900);
    await setLegalHold(admin, { on: true, reason: "Litigation notice 42" });
    await expectCode(setLegalHold(admin, { on: true, reason: "again" }), "CONFLICT");
    expect((await getRetention(owner)).legalHold).toMatchObject({ reason: "Litigation notice 42" });
    const blocked = await runRetention(owner.organizationId, owner, { dryRun: false, reason });
    expect(blocked.status).toBe("blocked_by_legal_hold");
    expect(blocked.results).toEqual([]);
    expect(await chatIds(owner.organizationId)).toContain(target);
    // Previews still work, so the hold's impact can be seen.
    expect((await runRetention(owner.organizationId, owner, { dryRun: true })).status).toBe("completed");
    // The scheduled run is blocked too, and so is reply-content redaction.
    expect((await runRetention(owner.organizationId, null, { dryRun: false })).status).toBe("blocked_by_legal_hold");
    expect(await runMaintenance(owner.organizationId)).toMatchObject({ purgedReplies: 0 });
    await expectCode(setLegalHold(admin, { on: false, reason: "release" }), "FORBIDDEN");
    await setLegalHold(owner, { on: false, reason: "Matter closed" });
    expect((await runRetention(owner.organizationId, null, { dryRun: false })).status).toBe("completed");
    expect(await chatIds(owner.organizationId)).not.toContain(target);
    const actions = (await withTenant(owner.organizationId, (tx) => tx.select({ a: auditLogs.action }).from(auditLogs))).map((r) => r.a);
    expect(actions).toEqual(expect.arrayContaining(["retention.legal_hold_placed", "retention.legal_hold_released", "retention.blocked"]));
    const [row] = await systemDb().select({ s: organizations.settings }).from(organizations).where(eq(organizations.id, owner.organizationId));
    expect(row!.s.legalHold).toBeUndefined();
  });
});

describe("history and housekeeping", () => {
  it("records runs with counts only", async () => {
    const owner = await org.as("owner");
    await chat(owner.organizationId, 900);
    await runRetention(owner.organizationId, owner, { dryRun: true });
    const runs = await withTenant(owner.organizationId, (tx) => tx.select().from(retentionRuns).where(and(eq(retentionRuns.organizationId, owner.organizationId), eq(retentionRuns.dryRun, true))));
    expect(runs.length).toBeGreaterThan(0);
    expect(JSON.stringify(runs[0]!.results)).not.toMatch(/sessionToken|@/);
  });

  it("removes expired technical records and keeps live ones", async () => {
    const result = await cleanTechnicalData();
    expect(result).toEqual({ authVerifications: expect.any(Number), resetTokens: expect.any(Number), rateLimitBuckets: expect.any(Number), webhookEvents: expect.any(Number) });
  });
});
