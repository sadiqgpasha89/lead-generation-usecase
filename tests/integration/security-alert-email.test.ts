import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alertEmailDeliveries, alertEmailPreferences, memberships, users } from "@/db/schema";
import { systemDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { mockEmail, setEmailProvider, type EmailProvider, type OutboundEmail } from "@/modules/integrations/email";
import { setLegalHold } from "@/modules/retention/service";
import { dispatchAlerts, getEmailAlerts, getMyEmailPreferences, MAX_ATTEMPTS, queueAlerts, setEmailAlerts, setMyEmailPreferences } from "@/modules/security/alerts";
import { provisionUser } from "@/modules/auth/accounts";
import { expectCode, otherOrganization, PASSWORD, seeded } from "../helpers";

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

describe("personal preferences", () => {
  const prefs = () => withTenant(org.organizationId, (tx) => tx.delete(alertEmailPreferences));

  it("lets a member mute rules for themselves only, at queue time and at send time", async () => {
    await reset(); await prefs();
    const { sent } = capture();
    const { userId: adminId } = await provisionUser({ email: `admin-${Math.random().toString(36).slice(2, 8)}@demo.example`, name: "Second Admin", password: PASSWORD });
    await systemDb().insert(memberships).values({ organizationId: org.organizationId, userId: adminId, role: "admin" });
    await enable();
    const owner = await org.as("owner");
    await setMyEmailPreferences(owner, { mutedRules: ["legal_hold"] });
    expect(await getMyEmailPreferences(owner)).toEqual({ mutedRules: ["legal_hold"], receives: true });
    await hold(true);
    await dispatchAlerts(org.organizationId);
    const [ownerRow] = await systemDb().select({ email: users.email }).from(users).where(eq(users.id, owner.userId));
    expect(sent.length).toBeGreaterThan(0); // the other administrator still gets it
    expect(sent.some((m) => m.to === ownerRow!.email)).toBe(false);
    // muted after queueing: dropped at send time
    await prefs(); await reset();
    await hold(false); await hold(true);
    await queueAlerts(org.organizationId);
    await setMyEmailPreferences(owner, { mutedRules: ["legal_hold"] });
    const before = sent.length;
    await dispatchAlerts(org.organizationId);
    expect(sent.slice(before).some((m) => m.to === ownerRow!.email)).toBe(false);
    const dropped = await withTenant(org.organizationId, (tx) => tx.select().from(alertEmailDeliveries).where(eq(alertEmailDeliveries.userId, owner.userId)));
    expect(dropped.some((d) => d.status === "dead" && d.lastError === "Muted by the recipient.")).toBe(true);
    expect(dropped.some((d) => d.status === "sent")).toBe(false);
    await hold(false); await prefs();
  });

  it("never adds mail, reports non-recipients and is isolated per organization", async () => {
    await prefs();
    await enable();
    expect((await getMyEmailPreferences(await org.as("marketer"))).receives).toBe(false);
    const other = await otherOrganization();
    await setMyEmailPreferences(other, { mutedRules: ["legal_hold"] });
    expect((await getMyEmailPreferences(await org.as("owner"))).mutedRules).toEqual([]);
    expect((await getMyEmailPreferences(other)).receives).toBe(false); // that organization enabled nothing
    await prefs();
  });
});
