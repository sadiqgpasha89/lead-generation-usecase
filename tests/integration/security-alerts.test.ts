import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { alertDeliveries, alertWebhooks } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { demoEmail } from "@/modules/admin/demo-seed";
import { auth } from "@/modules/auth/auth";
import { setLegalHold } from "@/modules/retention/service";
import { assertSafeWebhookUrl, createWebhook, deleteWebhook, dispatchAlerts, listWebhooks, MAX_ATTEMPTS, queueAlerts, RULES, sendDue, setWebhookFetch, sign, testWebhook, updateWebhook } from "@/modules/security/alerts";
import { hmac } from "@/lib/crypto";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setWebhookFetch(undefined));
const uniq = () => Math.random().toString(36).slice(2, 8);

type Hit = { url: string; headers: Headers; body: string };
function receiver(status = 200) {
  const hits: Hit[] = [];
  const state = { status };
  setWebhookFetch(async (url, init) => { hits.push({ url, headers: new Headers(init.headers), body: String(init.body) }); return new Response("{}", { status: state.status }); });
  return { hits, state };
}
const hook = async (rules: (keyof typeof RULES)[] = ["legal_hold"]) => createWebhook(await org.as("owner"), { name: `Hook ${uniq()}`, url: `https://hooks.example.com/${uniq()}`, rules });
const hold = async (on: boolean) => setLegalHold(await org.as("owner"), { on, reason: "Alert test" });
/** Isolate each test from webhooks created by earlier ones. */
async function clean() { await withTenant(org.organizationId, (tx) => tx.delete(alertWebhooks)); }

describe("webhook setup", () => {
  it("requires permission, only accepts safe public https addresses and shows the secret once", async () => {
    await clean();
    await expectCode(createWebhook(await org.as("marketer"), { name: "x y", url: "https://hooks.example.com/a", rules: ["legal_hold"] }), "FORBIDDEN");
    for (const bad of ["http://hooks.example.com/a", "https://10.0.0.5/a", "https://internal/a", "https://user:pw@hooks.example.com/a", "ftp://hooks.example.com"]) {
      await expectCode(createWebhook(await org.as("owner"), { name: "Bad one", url: bad, rules: ["legal_hold"] }), "VALIDATION_ERROR");
    }
    const h = await hook();
    expect(h.secret).toMatch(/^whsec_/);
    const listed = JSON.stringify(await listWebhooks(await org.as("owner")));
    expect(listed).not.toContain(h.secret);
    expect(listed).not.toContain("hooks.example.com/"); // the path may hold a token: only the host is shown
    const [row] = await withTenant(org.organizationId, (tx) => tx.select().from(alertWebhooks).where(eq(alertWebhooks.id, h.id)));
    expect(row!.secretSealed).not.toContain(h.secret);
    expect(() => assertSafeWebhookUrl("https://hooks.example.com/x")).not.toThrow();
  });

  it("is isolated per organization", async () => {
    await clean();
    const h = await hook();
    const other = await otherOrganization();
    expect((await listWebhooks(other)).webhooks).toEqual([]);
    await expectCode(deleteWebhook(other, h.id), "NOT_FOUND");
    await expectCode(testWebhook(other, h.id), "NOT_FOUND");
  });
});

describe("delivery", () => {
  it("sends a signed, minimal payload for a matching event once, and not for history or other rules", async () => {
    await clean();
    await hold(true); await hold(false); // before the webhook exists: must never be replayed
    const rx = receiver();
    const h = await hook(["legal_hold"]);
    await hook(["two_factor"]); // a webhook for a different rule gets nothing
    expect((await dispatchAlerts(org.organizationId)).sent).toBe(0);
    await hold(true);
    const r = await dispatchAlerts(org.organizationId);
    expect(r).toMatchObject({ queued: 1, sent: 1 });
    await hold(false);
    await dispatchAlerts(org.organizationId);
    expect(rx.hits).toHaveLength(2);
    const hit = rx.hits[0]!;
    const payload = JSON.parse(hit.body);
    expect(payload).toMatchObject({ event: "retention.legal_hold_placed", rule: "legal_hold", organizationId: org.organizationId });
    expect(hit.body).not.toContain("Alert test"); // the free-text reason is never sent
    const ts = Number(/t=(\d+)/.exec(hit.headers.get("x-kan-signature")!)![1]);
    expect(hit.headers.get("x-kan-signature")).toBe(`t=${ts},v1=${hmac(h.secret, `${ts}.${hit.body}`)}`);
    expect(hit.headers.get("x-kan-delivery")).toBeTruthy();
    expect(sign(h.secret, ts, hit.body)).toBe(hit.headers.get("x-kan-signature"));
  });

  it("is idempotent: re-checking never queues the same event twice", async () => {
    await clean();
    receiver();
    await hook();
    await hold(true);
    expect(await queueAlerts(org.organizationId)).toBe(1);
    expect(await queueAlerts(org.organizationId)).toBe(0);
    await hold(false);
  });

  it("retries failures with a delay, then stops after the limit", async () => {
    await clean();
    const rx = receiver(500);
    await hook();
    await hold(true);
    await queueAlerts(org.organizationId);
    expect(await sendDue(org.organizationId)).toMatchObject({ sent: 0, failed: 1 });
    expect(await sendDue(org.organizationId)).toMatchObject({ failed: 0 }); // not due yet
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await withTenant(org.organizationId, (tx) => tx.update(alertDeliveries).set({ nextAttemptAt: new Date(Date.now() - 1000) }));
      await sendDue(org.organizationId);
    }
    const [d] = await withTenant(org.organizationId, (tx) => tx.select().from(alertDeliveries));
    expect(d).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS });
    expect(rx.hits).toHaveLength(MAX_ATTEMPTS);
    await hold(false);
  });

  it("does not replay what happened while a webhook was off", async () => {
    await clean();
    const rx = receiver();
    const h = await hook();
    await updateWebhook(await org.as("owner"), h.id, { enabled: false });
    await hold(true);
    await updateWebhook(await org.as("owner"), h.id, { enabled: true });
    expect((await dispatchAlerts(org.organizationId)).queued).toBe(0);
    expect(rx.hits).toHaveLength(0);
    await hold(false);
  });

  it("alerts on repeated failed sign-ins for a member, without naming them", async () => {
    await clean();
    const rx = receiver();
    await hook(["failed_sign_ins"]);
    const email = demoEmail("analyst");
    for (let i = 0; i < 5; i++) await auth().api.signInEmail({ body: { email, password: "wrong-wrong-wrong-1" } }).catch(() => undefined);
    await dispatchAlerts(org.organizationId);
    await dispatchAlerts(org.organizationId); // same hour: still one alert
    expect(rx.hits).toHaveLength(1);
    expect(rx.hits[0]!.body).not.toContain(email);
    expect(JSON.parse(rx.hits[0]!.body)).toMatchObject({ event: "failed_sign_ins", failures: expect.any(Number) });
  });

  it("test deliveries reach the endpoint but are not stored, and errors are reported", async () => {
    await clean();
    const rx = receiver();
    const h = await hook();
    await testWebhook(await org.as("owner"), h.id);
    expect(JSON.parse(rx.hits[0]!.body).event).toBe("test");
    expect(await withTenant(org.organizationId, (tx) => tx.select().from(alertDeliveries))).toHaveLength(0);
    rx.state.status = 500;
    await expect(testWebhook(await org.as("owner"), h.id)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    void systemDb;
  });
});
