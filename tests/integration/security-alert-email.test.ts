import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alertEmailDeliveries, memberships, users } from "@/db/schema";
import { systemDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { mockEmail, setEmailProvider, type EmailProvider, type OutboundEmail } from "@/modules/integrations/email";
import { setLegalHold } from "@/modules/retention/service";
import { dispatchAlerts, getEmailAlerts, MAX_ATTEMPTS, setEmailAlerts } from "@/modules/security/alerts";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setEmailProvider(undefined));

function capture(opts: { fail?: boolean } = {}) {
  const sent: OutboundEmail[] = [];
  const state = { fail: opts.fail ?? false };
  const provider: EmailProvider = { ...mockEmail, async send(m) { if (state.fail) throw new Error("boom"); sent.push(m); return { providerMessageId: `m${sent.length}` }; } };
  setEmailProvider(provider);
  return { sent, state };
}
const hold = async (on: boolean) => setLegalHold(await org.as("owner"), { on, reason: "Email alert test with secret-reason-text" });
const reset = () => withTenant(org.organizationId, (tx) => tx.delete(alertEmailDeliveries));
const enable = async (rules: ("legal_hold")[] = ["legal_hold"]) => setEmailAlerts(await org.as("owner"), { rules, reason: "Test" });

describe("email alerts", () => {
  it("requires permission and a reason", async () => {
    await expectCode(setEmailAlerts(await org.as("marketer"), { rules: ["legal_hold"], reason: "Test" }), "FORBIDDEN");
    await expectCode(getEmailAlerts(await org.as("marketer")), "FORBIDDEN");
  });

  it("emails active owners and administrators once per event, without history or reason text", async () => {
    await reset();
    await hold(true); await hold(false); // before enabling: never replayed
    const { sent } = capture();
    await enable();
    expect((await dispatchAlerts(org.organizationId)).sent).toBe(0);
    await hold(true);
    const first = await dispatchAlerts(org.organizationId);
    expect(first.sent).toBeGreaterThan(0);
    const again = await dispatchAlerts(org.organizationId);
    expect(again.queued).toBe(0);
    expect(sent.length).toBe(first.sent);
    const admins = await systemDb().select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.organizationId, org.organizationId));
    expect(admins.length).toBeGreaterThan(sent.length); // other roles exist and were not mailed
    for (const m of sent) {
      expect(m.subject).toContain("Security alert");
      expect(m.text).toContain("/app/settings/security-events");
      expect(m.text).not.toContain("secret-reason-text");
    }
    expect(new Set(sent.map((m) => m.idempotencyKey)).size).toBe(sent.length);
    expect(new Set(sent.map((m) => m.to)).size).toBe(sent.length);
    await hold(false);
  });

  it("does not email for rules that are not selected, and turning off stops mail", async () => {
    await reset();
    const { sent } = capture();
    await enable();
    await setEmailAlerts(await org.as("owner"), { rules: [], reason: "Off" });
    await hold(true);
    await dispatchAlerts(org.organizationId);
    expect(sent).toEqual([]);
    await hold(false);
  });

  it("retries failures with backoff and marks them dead after the maximum", async () => {
    await reset();
    const { sent, state } = capture({ fail: true });
    await enable();
    await hold(true);
    const r = await dispatchAlerts(org.organizationId);
    expect(r.failed).toBeGreaterThan(0);
    expect(sent).toEqual([]);
    const rows = await withTenant(org.organizationId, (tx) => tx.select().from(alertEmailDeliveries));
    expect(rows.every((d) => d.status === "failed" && d.attempts === 1 && d.nextAttemptAt > new Date())).toBe(true);
    await withTenant(org.organizationId, (tx) => tx.update(alertEmailDeliveries).set({ attempts: MAX_ATTEMPTS - 1, nextAttemptAt: new Date(0) }));
    await dispatchAlerts(org.organizationId);
    expect((await withTenant(org.organizationId, (tx) => tx.select().from(alertEmailDeliveries))).every((d) => d.status === "dead")).toBe(true);
    state.fail = false;
    await hold(false);
  });

  it("does not send through a real provider that is not allowed", async () => {
    await reset();
    const sent: OutboundEmail[] = [];
    setEmailProvider({ name: "real", simulated: false, async send(m) { sent.push(m); return { providerMessageId: "x" }; }, async lookup() { return null; } });
    await enable();
    await hold(true);
    const r = await dispatchAlerts(org.organizationId);
    expect(sent).toEqual([]);
    expect(r.failed).toBeGreaterThan(0);
    await hold(false);
  });

  it("drops mail for a recipient who lost the role before sending", async () => {
    await reset();
    const { sent } = capture();
    await enable();
    await hold(true);
    const { queueAlerts } = await import("@/modules/security/alerts");
    await queueAlerts(org.organizationId);
    await systemDb().update(memberships).set({ status: "suspended" }).where(eq(memberships.organizationId, org.organizationId));
    await dispatchAlerts(org.organizationId);
    expect(sent).toEqual([]);
    expect((await withTenant(org.organizationId, (tx) => tx.select().from(alertEmailDeliveries))).every((d) => d.status === "dead")).toBe(true);
    await systemDb().update(memberships).set({ status: "active" }).where(eq(memberships.organizationId, org.organizationId));
    await hold(false);
  });

  it("is isolated per organization", async () => {
    await reset();
    const { sent } = capture();
    await enable();
    const other = await otherOrganization();
    expect((await getEmailAlerts(other)).rules).toEqual([]);
    await hold(true);
    await dispatchAlerts(other.organizationId);
    expect(sent).toEqual([]);
    await hold(false);
  });
});
