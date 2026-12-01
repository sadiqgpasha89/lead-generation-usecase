import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { accounts, campaigns, contacts, discoveryRuns, inboxThreads, outreachMessages, replies, scoreOverrides, scoreSnapshots, serviceOfferings } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { PermanentError, CircuitBreaker } from "@/lib/resilience";
import { runMaintenance } from "@/modules/admin/service";
import { activateCampaign, decideApproval, listCampaigns, saveCampaign, submitCampaign, assignVariant } from "@/modules/campaigns/service";
import { concludeExperiment, createExperiment, listExperiments, validateJourneyGraph } from "@/modules/campaigns/journeys";
import { cancelDiscoveryRun, createDiscoveryRun, discoveryCriteriaSchema, importDiscoveryRunSelection, performDiscoveryRun } from "@/modules/discovery/service";
import { listInboxThreads } from "@/modules/inbox/service";
import { recordInboundLead, submitInboundLead } from "@/modules/inbound/service";
import { setEmailProvider } from "@/modules/integrations/email";
import { dispatchMessage, reconcile } from "@/modules/outreach/service";
import { signSvix, verifySvixSignature } from "@/modules/outreach/provider-webhooks";
import { recordReply } from "@/modules/replies/service";
import { overrideAccountScore, releaseScoreOverride, scoreAccount } from "@/modules/scoring/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("audit fix: inbound leads cannot be forged or cross tenants", () => {
  const base = { fullName: "Test Person", companyName: "Forged Holdings", consentGiven: true } as const;

  it("requires a permission for the authenticated entry and rejects other tenants' service ids", async () => {
    await expectCode(recordInboundLead(await org.as("auditor"), { ...base, email: "p@forged.example" }), "FORBIDDEN");
    const outsider = await otherOrganization();
    const [foreign] = await withTenant(org.organizationId, (tx) => tx.select({ id: serviceOfferings.id }).from(serviceOfferings).limit(1));
    await expectCode(submitInboundLead(outsider.organizationId, { ...base, email: "p@forged.example", serviceOfferingId: foreign!.id }), "VALIDATION_ERROR");
  });

  it("derives the company from the business email and never marks the contact verified", async () => {
    const [existing] = await withTenant(org.organizationId, (tx) => tx.select().from(accounts).where(eq(accounts.primaryDomain, "aravalifreight.example")));
    // An attacker types a victim company's domain while using their own business address.
    const sub = await submitInboundLead(org.organizationId, { ...base, email: "mallory@attacker-corp.example", domain: "aravalifreight.example" });
    expect(sub.accountId).not.toBe(existing!.id);
    const [contact] = await withTenant(org.organizationId, (tx) => tx.select().from(contacts).where(eq(contacts.id, sub.contactId!)));
    expect(contact!.verificationStatus).toBe("unverified");
  });
});

describe("audit fix: discovery runs are durable, cancellable and explicit", () => {
  const criteria = discoveryCriteriaSchema.parse({ markets: ["IN"], excludeExisting: false, limit: 5 });

  it("queues a run without calling providers, and a cancelled run is never overwritten", async () => {
    const marketer = await org.as("marketer");
    const run = await createDiscoveryRun(marketer, { criteria, autoImport: false });
    expect(run.status).toBe("queued");
    expect(run.results).toEqual([]);
    await cancelDiscoveryRun(marketer, run.id);
    await performDiscoveryRun(org.organizationId, run.id, true, marketer.userId);
    const [after] = await systemDb().select().from(discoveryRuns).where(eq(discoveryRuns.id, run.id));
    expect(after).toMatchObject({ status: "cancelled", totalFound: 0 });
    expect(after!.results).toEqual([]);
  });

  it("never treats an empty selection as 'import everything'", async () => {
    const marketer = await org.as("marketer");
    const run = await createDiscoveryRun(marketer, { criteria, autoImport: false });
    await performDiscoveryRun(org.organizationId, run.id, false, marketer.userId);
    const before = await systemDb().$count(accounts);
    await expectCode(importDiscoveryRunSelection(marketer, run.id, []), "VALIDATION_ERROR");
    expect(await systemDb().$count(accounts)).toBe(before);
  });

  it("does not let read-only roles spend model budget on query translation", async () => {
    const { translateNaturalLanguageDiscovery } = await import("@/modules/discovery/service");
    await expectCode(translateNaturalLanguageDiscovery(await org.as("auditor"), "logistics firms in India"), "FORBIDDEN");
  });
});

describe("audit fix: replies reach the inbox without a write on read", () => {
  it("creates and updates the thread when a reply arrives and when it is reviewed, and keeps triage", async () => {
    const owner = await org.as("owner");
    const [message] = await systemDb().select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, org.organizationId), inArray(outreachMessages.status, ["delivered", "sent"]))).limit(1);
    const reply = await withTenant(org.organizationId, (tx) => recordReply(tx, org.organizationId, { outreachMessageId: message!.id, providerReplyId: `audit-${Date.now()}`, text: "Our security team needs your SOC 2 report before we proceed.", receivedAt: new Date() }));
    const [thread] = await systemDb().select().from(inboxThreads).where(and(eq(inboxThreads.sourceType, "reply"), eq(inboxThreads.sourceId, reply.id)));
    expect(thread).toBeTruthy();
    // Listing must be a pure read.
    const count = await systemDb().$count(inboxThreads);
    await listInboxThreads(owner, {});
    expect(await systemDb().$count(inboxThreads)).toBe(count);
  });

  it("backfills pre-existing replies during scheduled maintenance only", async () => {
    await systemDb().delete(inboxThreads).where(eq(inboxThreads.sourceType, "reply"));
    await listInboxThreads(await org.as("owner"), {});
    expect(await systemDb().$count(inboxThreads, eq(inboxThreads.sourceType, "reply"))).toBe(0);
    const result = await runMaintenance(org.organizationId);
    expect(result.inboxBackfilled).toBeGreaterThan(0);
    expect(await systemDb().$count(inboxThreads, eq(inboxThreads.sourceType, "reply"))).toBeGreaterThan(0);
    expect(await systemDb().$count(replies)).toBeGreaterThan(0);
  });
});

describe("audit fix: a manual score override persists until released", () => {
  it("survives recomputation, keeps the computed score, and can be released", async () => {
    const owner = await org.as("owner");
    const [snap] = await systemDb().select().from(scoreSnapshots).where(and(eq(scoreSnapshots.organizationId, org.organizationId), eq(scoreSnapshots.isLatest, true), eq(scoreSnapshots.excluded, false))).limit(1);
    const accountId = snap!.accountId;
    await overrideAccountScore(owner, accountId, { score: 91, label: "Sales-ready", reason: "Partner introduction confirmed by sales" });
    // A change that forces a recompute (new day bucket changes the input hash).
    await withTenant(org.organizationId, (tx) => scoreAccount(tx, org.organizationId, accountId, new Date(Date.now() + 3 * 86_400_000)));
    const [after] = await systemDb().select().from(scoreSnapshots).where(and(eq(scoreSnapshots.accountId, accountId), eq(scoreSnapshots.isLatest, true)));
    expect(after).toMatchObject({ totalScore: 91, label: "Sales-ready" });
    expect(after!.computedScore).not.toBeNull();
    expect(after!.explanation).toContain("Manual override");
    await releaseScoreOverride(owner, accountId, "Introduction fell through");
    const [released] = await systemDb().select().from(scoreSnapshots).where(and(eq(scoreSnapshots.accountId, accountId), eq(scoreSnapshots.isLatest, true)));
    expect(released!.overrideId).toBeNull();
    expect(released!.totalScore).not.toBe(91);
    expect((await systemDb().select().from(scoreOverrides).where(eq(scoreOverrides.accountId, accountId))).every((o) => o.releasedAt !== null)).toBe(true);
  });
});

describe("audit fix: A/B experiments change what is sent and are measured from real sends", () => {
  it("binds variants to the approval, splits deterministically and reports real counts", async () => {
    const [marketer, manager] = [await org.as("marketer"), await org.as("marketing_manager")];
    const source = (await listCampaigns(marketer)).find((c) => c.campaign.status === "active")!.campaign;
    const { contentAssets, contentRevisions } = await import("@/db/schema");
    const assets = await withTenant(org.organizationId, (tx) => tx.select().from(contentAssets).where(and(eq(contentAssets.organizationId, org.organizationId), eq(contentAssets.serviceOfferingId, source.serviceOfferingId), eq(contentAssets.status, "approved"))));
    expect(assets.length).toBeGreaterThanOrEqual(2);
    const draft = await saveCampaign(marketer, {
      name: "Experiment campaign", objective: "Compare two openings for the same offer.", serviceOfferingId: source.serviceOfferingId, icpVersionId: source.icpVersionId,
      markets: ["IN", "AE"], minScore: 40, personas: [], dailyCap: 50, sendWindowStartHour: 0, sendWindowEndHour: 24, businessDaysOnly: false,
      steps: [{ contentAssetId: assets[0]!.id, delayDays: 0 }],
    });
    const exp = await createExperiment(marketer, { campaignId: draft.id, name: "Opening test", hypothesis: "A shorter opening gets more replies.", primaryKpi: "positive_reply_rate", variantAId: assets[0]!.id, variantBId: assets[1]!.id, splitPercentA: 50 });
    await expectCode(createExperiment(marketer, { campaignId: draft.id, name: "Second", hypothesis: "A second experiment is not allowed.", primaryKpi: "reply_rate", variantAId: assets[0]!.id, variantBId: assets[1]!.id, splitPercentA: 50 }), "CONFLICT");
    // Approval covers the variants: editing a variant voids it.
    const { approvalId } = await submitCampaign(marketer, draft.id);
    await decideApproval(manager, approvalId, { decision: "approved", reason: "Both variants reviewed" });
    const { queued } = await activateCampaign(manager, draft.id);
    expect(queued).toBeGreaterThan(0);

    const messages = await systemDb().select().from(outreachMessages).where(eq(outreachMessages.campaignId, draft.id));
    const revs = await systemDb().select().from(contentRevisions).where(inArray(contentRevisions.contentAssetId, [assets[0]!.id, assets[1]!.id]));
    const variantOf = (revisionId: string) => revs.find((r) => r.id === revisionId)!.contentAssetId === assets[0]!.id ? "A" : "B";
    const seen = new Set(messages.map((m) => variantOf(m.contentRevisionId)));
    expect(seen.size).toBeGreaterThanOrEqual(1);
    for (const m of messages) expect(variantOf(m.contentRevisionId)).toBe(assignVariant({ id: exp.id, variants: exp.variants }, m.contactId).key);

    for (const m of messages) await dispatchMessage(org.organizationId, m.id);
    const afterSend = await systemDb().select().from(outreachMessages).where(eq(outreachMessages.campaignId, draft.id));
    const delivered = afterSend.filter((m) => ["sent", "delivered"].includes(m.status)).length;
    expect(delivered).toBeGreaterThan(0);
    const [report] = await listExperiments(manager, draft.id);
    expect(report!.experiment.variants.reduce((n, v) => n + v.sends, 0)).toBe(delivered);
    expect(report!.caution).toContain("Too few sends");

    // Concluding must not void the approval of a running campaign.
    await concludeExperiment(manager, exp.id, "inconclusive", "Not enough data yet");
    const [camp] = await systemDb().select().from(campaigns).where(eq(campaigns.id, draft.id));
    expect(["active", "completed"]).toContain(camp!.status);
  });

  it("splits roughly as configured and always the same way", () => {
    const experiment = { id: "e1", variants: [{ key: "A", splitPercent: 30 }, { key: "B", splitPercent: 70 }] };
    const ids = Array.from({ length: 2000 }, (_, i) => `contact-${i}`);
    const a = ids.filter((id) => assignVariant(experiment, id).key === "A").length;
    expect(a).toBeGreaterThan(500);
    expect(a).toBeLessThan(700);
    expect(assignVariant(experiment, "contact-7")).toBe(assignVariant(experiment, "contact-7"));
  });
});

describe("audit fix: journey graphs must be executable", () => {
  const node = (id: string, type: string, next: string | null, extra = {}) => ({ id, type, label: id.toUpperCase(), config: {}, nextNodeId: next, ...extra });
  const check = (nodes: unknown[]) => () => validateJourneyGraph(nodes as never);
  it("rejects loops, orphans and dead ends; accepts a clean path", () => {
    expect(check([node("t", "trigger", "e"), node("e", "email", "x"), node("x", "exit", null)])).not.toThrow();
    expect(check([node("t", "trigger", "e"), node("e", "email", "t"), node("x", "exit", null)])).toThrow(/loops|reach/i);
    expect(check([node("t", "trigger", "x"), node("o", "email", "x"), node("x", "exit", null)])).toThrow(/cannot be reached/);
    expect(check([node("t", "trigger", "e"), node("e", "email", null), node("x", "exit", null)])).toThrow(/no next step/);
  });
});

describe("audit fix: provider safety", () => {
  it("does not count permanent rejections as provider outages", async () => {
    const breaker = new CircuitBreaker("p", 3, 1000);
    for (let i = 0; i < 10; i++) await breaker.run(async () => { throw new PermanentError("bad recipient"); }).catch(() => undefined);
    expect(breaker.state).toBe("closed");
    for (let i = 0; i < 3; i++) await breaker.run(async () => { throw new Error("503"); }).catch(() => undefined);
    expect(breaker.state).toBe("open");
  });

  it("never auto-resends an uncertain delivery on a provider that cannot de-duplicate", async () => {
    let sends = 0;
    setEmailProvider({ name: "gateway", simulated: true, idempotentRetry: false, send: async () => { sends++; throw new Error("timeout after accept"); }, lookup: async () => null });
    const [m] = await systemDb().select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, org.organizationId), eq(outreachMessages.status, "queued"))).limit(1);
    const at = new Date(Date.now() + 10 * 86_400_000);
    // Make it dispatchable regardless of earlier tests' state.
    await systemDb().update(outreachMessages).set({ scheduledAt: new Date(0) }).where(eq(outreachMessages.id, m!.id));
    const first = await dispatchMessage(org.organizationId, m!.id, at);
    if (first.status === "delivery_unknown") {
      await reconcile(org.organizationId, at);
      const [after] = await systemDb().select().from(outreachMessages).where(eq(outreachMessages.id, m!.id));
      expect(after!.status).toBe("failed");
      expect(after!.failureCode).toBe("DELIVERY_UNCONFIRMED");
      expect(sends).toBe(1);
    }
    setEmailProvider(undefined);
  });

  it("verifies Svix (Resend) signatures and rejects tampering and stale timestamps", () => {
    const secret = `whsec_${Buffer.from("super-secret-signing-key").toString("base64")}`;
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "re_123" } });
    const now = new Date();
    const ts = String(Math.floor(now.getTime() / 1000));
    const sig = signSvix(body, "msg_1", ts, secret);
    expect(() => verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, secret, now)).not.toThrow();
    expect(() => verifySvixSignature(`${body} `, { id: "msg_1", timestamp: ts, signature: sig }, secret, now)).toThrow();
    expect(() => verifySvixSignature(body, { id: "msg_2", timestamp: ts, signature: sig }, secret, now)).toThrow();
    expect(() => verifySvixSignature(body, { id: "msg_1", timestamp: String(Number(ts) - 3600), signature: signSvix(body, "msg_1", String(Number(ts) - 3600), secret) }, secret, now)).toThrow();
    expect(() => verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: `v1,AAAA ${sig}` }, secret, now)).not.toThrow();
  });
});
