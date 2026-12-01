import { and, eq, inArray } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { agentRuns, approvals, contacts, opportunities, outreachMessages, replies, suppressions, webhookEvents } from "@/db/schema";
import { PermanentError } from "@/lib/resilience";
import { setOutboundPaused } from "@/modules/governance/kill-switch";
import { addManualSuppression } from "@/modules/governance/suppression";
import { mockEmail, setEmailProvider, type EmailProvider, type OutboundEmail } from "@/modules/integrations/email";
import { dispatchMessage, processCampaign, reconcile } from "@/modules/outreach/service";
import { readUnsubscribeToken, unsubscribeToken } from "@/modules/outreach/render";
import { unsubscribe } from "@/modules/outreach/unsubscribe";
import { processWebhook, signWebhook } from "@/modules/outreach/webhooks";
import { createHandoff } from "@/modules/sales/handoff";
import { createRun, beginRun } from "@/modules/agents/runtime";
import { expectCode, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setEmailProvider(undefined));

/** A moment after the message is due, even if an earlier test deferred it. */
const due = (m: { scheduledAt: Date }) => new Date(Math.max(Date.now(), m.scheduledAt.getTime()) + 3_600_000);
const queued = async () => systemDb().select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, org.organizationId), inArray(outreachMessages.status, ["queued", "deferred"]))).orderBy(outreachMessages.id);
const message = async (id: string) => (await systemDb().select().from(outreachMessages).where(eq(outreachMessages.id, id)))[0]!;
function recording(behaviour: (m: OutboundEmail) => Promise<{ providerMessageId: string }> = (m) => mockEmail.send(m)) {
  const sent: OutboundEmail[] = [];
  const provider: EmailProvider = { name: "mock", simulated: true, idempotentRetry: true, send: async (m) => { sent.push(m); return behaviour(m); }, lookup: (k) => mockEmail.lookup(k) };
  setEmailProvider(provider);
  return sent;
}

describe("seeded demo", () => {
  it("contains a coherent end-to-end story", async () => {
    const all = await systemDb().select().from(outreachMessages).where(eq(outreachMessages.organizationId, org.organizationId));
    expect(all.some((m) => m.status === "delivered")).toBe(true);
    expect(await systemDb().$count(opportunities)).toBeGreaterThan(0);
    expect((await systemDb().select().from(approvals).where(eq(approvals.status, "pending"))).length).toBe(1);
    const failed = await systemDb().select().from(agentRuns).where(eq(agentRuns.status, "failed"));
    expect(failed).toEqual([]);
    expect((await systemDb().select().from(contacts)).every((c) => !c.businessEmail || c.businessEmail.endsWith(".example"))).toBe(true);
  });
});

describe("dispatch", () => {
  it("sends once however many times and however concurrently it is called", async () => {
    const sent = recording();
    const [m] = await queued();
    const at = due(m!);
    await Promise.all([dispatchMessage(org.organizationId, m!.id, at), dispatchMessage(org.organizationId, m!.id, at)]);
    await dispatchMessage(org.organizationId, m!.id, at);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers["List-Unsubscribe"]).toContain("/unsubscribe/");
    expect(sent[0]!.text).not.toContain("{{");
    expect((await message(m!.id)).status).toBe("sent");
  });
  it("does not send before the scheduled time", async () => {
    const sent = recording();
    const [m] = await queued();
    expect((await dispatchMessage(org.organizationId, m!.id, new Date(m!.scheduledAt.getTime() - 1000))).reasons).toContain("NOT_DUE");
    expect(sent).toHaveLength(0);
  });
  it("blocks a recipient who unsubscribes after queueing and before dispatch", async () => {
    const sent = recording();
    const [m] = await queued();
    const earlier = (await systemDb().select().from(outreachMessages).where(and(eq(outreachMessages.contactId, m!.contactId), eq(outreachMessages.stepNumber, 1))))[0]!;
    const token = unsubscribeToken(org.organizationId, earlier.id);
    expect(readUnsubscribeToken(token)).not.toBeNull();
    await unsubscribe(token);
    await unsubscribe(token);
    expect((await message(m!.id)).status).toBe("suppressed");
    await dispatchMessage(org.organizationId, m!.id, due(m!));
    expect(sent).toHaveLength(0);
  });
  it("re-checks suppression at dispatch even if the queue was not withdrawn", async () => {
    const sent = recording();
    const [m] = await queued();
    await addManualSuppression(await org.as("marketer"), { contactId: m!.contactId, reason: "asked by phone" });
    await systemDb().update(outreachMessages).set({ status: "queued" }).where(eq(outreachMessages.id, m!.id));
    expect((await dispatchMessage(org.organizationId, m!.id, due(m!))).reasons).toContain("SUPPRESSED");
    expect(sent).toHaveLength(0);
  });
  it("stops everything while the kill switch is on", async () => {
    const sent = recording();
    const owner = await org.as("owner");
    await setOutboundPaused(owner, true, "Incident drill");
    const [m] = await queued();
    expect((await dispatchMessage(org.organizationId, m!.id, due(m!))).reasons).toContain("KILL_SWITCH");
    expect(sent).toHaveLength(0);
    await setOutboundPaused(owner, false, "Drill finished");
  });
  it("blocks a real provider outside production", async () => {
    let called = false;
    setEmailProvider({ name: "real", simulated: false, idempotentRetry: false, send: async () => { called = true; return { providerMessageId: "x1234" }; }, lookup: async () => null });
    const [m] = await queued();
    expect((await dispatchMessage(org.organizationId, m!.id, due(m!))).reasons).toContain("PROVIDER_NOT_ALLOWED");
    expect(called).toBe(false);
  });
  it("reconciles an uncertain delivery instead of resending", async () => {
    const sent = recording(async (m) => { await mockEmail.send(m); throw new Error("timeout after accept"); });
    const [m] = await queued();
    const at = due(m!);
    expect((await dispatchMessage(org.organizationId, m!.id, at)).status).toBe("delivery_unknown");
    await dispatchMessage(org.organizationId, m!.id, at);
    await reconcile(org.organizationId, at);
    expect((await message(m!.id)).status).toBe("sent");
    expect(sent).toHaveLength(1);
  });
  it("does not retry a permanent rejection", async () => {
    const sent = recording(async () => { throw new PermanentError("bad recipient"); });
    const [m] = await queued();
    expect((await dispatchMessage(org.organizationId, m!.id, due(m!))).status).toBe("failed");
    await processCampaign(org.organizationId, m!.campaignId, new Date(Date.now() - 1));
    expect(sent.filter((s) => s.idempotencyKey === m!.idempotencyKey)).toHaveLength(1);
  });
});

describe("webhooks", () => {
  const event = async (type: string, extra: Record<string, unknown> = {}) => {
    const [m] = await systemDb().select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, org.organizationId), eq(outreachMessages.status, "delivered"))).limit(1);
    return { m: m!, raw: JSON.stringify({ eventId: `evt_${type}_${m!.id}`, organizationId: org.organizationId, type, providerMessageId: m!.providerMessageId, occurredAt: new Date().toISOString(), ...extra }) };
  };
  it("rejects bad signatures without side effects", async () => {
    const { raw } = await event("complained");
    const before = await systemDb().$count(webhookEvents);
    await expectCode(processWebhook("mock-email", raw, "t=1,v1=00"), "INVALID_SIGNATURE");
    expect(await systemDb().$count(webhookEvents)).toBe(before);
  });
  it("applies an event once and suppresses on hard bounce", async () => {
    const { m, raw } = await event("bounced", { bounceType: "hard" });
    expect((await processWebhook("mock-email", raw, signWebhook(raw))).duplicate).toBe(false);
    expect((await processWebhook("mock-email", raw, signWebhook(raw))).duplicate).toBe(true);
    expect((await message(m.id)).status).toBe("bounced");
    expect((await systemDb().select().from(suppressions).where(eq(suppressions.contactId, m.contactId))).length).toBe(1);
  });
  it("creates one handoff per positive reply even when replayed", async () => {
    const [r] = await systemDb().select().from(replies).where(and(eq(replies.organizationId, org.organizationId), eq(replies.category, "meeting_request")));
    const run = await createRun(org.organizationId, { workflowName: "salesHandoff", idempotencyKey: "replay-test" });
    await beginRun(org.organizationId, run.id);
    const before = await systemDb().$count(opportunities);
    const result = await createHandoff(org.organizationId, r!.id, run.id);
    expect(result.created).toBe(false);
    expect(await systemDb().$count(opportunities)).toBe(before);
  });
});

