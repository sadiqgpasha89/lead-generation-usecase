import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { accounts, audienceListMembers, workflowRuns } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount, setAccountStatus } from "@/modules/accounts/service";
import { createAudience, getAudience } from "@/modules/audiences/service";
import { createTopic, recordObservations } from "@/modules/intent/service";
import { ingestSignal, reviewSignal } from "@/modules/signals/service";
import {
  activateWorkflow, createWorkflow, definitionSchema, drainRuns, dryRun, evaluate, getWorkflow, listRuns, listTasks, completeTask, pauseWorkflow, retryRun, runsQuery,
  saveVersion, tasksQuery, type Facts,
} from "@/modules/workflows/service";
import type { WorkflowEvent } from "@/db/schema";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const def = (v: unknown) => definitionSchema.parse(v);

async function pendingSignal(accountId: string, type: "funding" | "hiring" = "funding", confidence = 0.8) {
  return withTenant(org.organizationId, (tx) => ingestSignal(tx, org.organizationId, {
    accountId, signalType: type, title: `Signal ${uniq()}`, neutralSummary: "Neutral summary of a sourced event.", confidence, strength: 0.6, relevantServiceIds: [],
    evidence: [{ sourceType: "provider", sourceName: "Test source", sourceUrl: `https://news.example/${uniq()}`, shortSummary: `Evidence ${uniq()}`, confidence }],
  }));
}
async function account(extra: { country?: string } = {}) {
  const m = await org.as("marketer");
  return createAccount(m, { legalName: `WF ${uniq()}`, domain: `wf-${uniq()}.example`, countryCode: extra.country ?? "IN", technologies: [] });
}

describe("rule evaluation (pure)", () => {
  const facts: Facts = { status: "prospect", country: "IN", industry: "Logistics", fitScore: 72, ownerUserId: null };
  const ev: WorkflowEvent = { trigger: "signal_accepted", accountId: "a", refId: "r", summary: "s", signalType: "funding", confidence: 0.8 };
  const task = { type: "create_task", title: "Follow up" };
  it("matches only when every condition passes and explains each check", () => {
    const ok = evaluate(def({ conditions: { minFitScore: 70, signalTypes: ["funding"], countries: ["in"] }, actions: [task] }), ev, facts);
    expect(ok.matched).toBe(true);
    const no = evaluate(def({ conditions: { minFitScore: 80 }, actions: [task] }), ev, facts);
    expect(no.matched).toBe(false);
    expect(no.checks.find((c) => c.name === "minFitScore")).toMatchObject({ ok: false });
    expect(evaluate(def({ conditions: { minFitScore: 10 }, actions: [task] }), ev, { ...facts, fitScore: null }).matched).toBe(false);
  });
  it("never acts on protected account statuses, whatever the rule says", () => {
    for (const status of ["customer", "competitor", "partner", "excluded", "archived"]) {
      expect(evaluate(def({ conditions: {}, actions: [task] }), ev, { ...facts, status }).matched).toBe(false);
    }
  });
  it("rejects malformed definitions", () => {
    expect(() => def({ conditions: { unknown: 1 }, actions: [task] })).toThrow();
    expect(() => def({ conditions: {}, actions: [] })).toThrow();
    expect(() => def({ conditions: {}, actions: [{ type: "send_email" }] })).toThrow();
  });
});

describe("workflow lifecycle and execution", () => {
  it("runs a signal-triggered workflow end to end: task, audience, owner, once per event", async () => {
    const admin = await org.as("owner");
    const a = await account();
    const audience = await createAudience(admin, { name: `WF audience ${uniq()}`, kind: "static", criteria: {}, accountIds: [] });
    const created = await createWorkflow(admin, {
      name: `Funding play ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 20,
      definition: def({ conditions: { signalTypes: ["funding"], minSignalConfidence: 0.7 }, actions: [
        { type: "create_task", title: "Review funding event", assignTo: "unassigned" }, { type: "add_to_audience", audienceId: audience.id }, { type: "assign_owner", userId: admin.userId },
      ] }),
    });
    await activateWorkflow(admin, created.id);
    const s = await pendingSignal(a.accountId);
    const marketer = await org.as("marketer");
    await reviewSignal(marketer, s.id, { decision: "accepted", reason: "Verified against the source." });
    const runs = (await listRuns(marketer, runsQuery.parse({ workflowId: created.id })));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "succeeded", version: 1 });
    expect(runs[0]!.results.map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect((await getAudience(marketer, audience.id)).members.map((m: { accountId: string }) => m.accountId)).toContain(a.accountId);
    const [row] = await withTenant(org.organizationId, (tx) => tx.select({ o: accounts.ownerUserId }).from(accounts).where(eq(accounts.id, a.accountId)));
    expect(row?.o).toBe(admin.userId);
    expect((await listTasks(marketer, tasksQuery.parse({}))).some((t) => t.title === "Review funding event" && t.accountName)).toBe(true);
    // Replaying the same event must not create another run.
    await drainRuns(org.organizationId);
    expect(await listRuns(marketer, runsQuery.parse({ workflowId: created.id }))).toHaveLength(1);
  });

  it("does not fire on non-matching events, protected accounts or paused workflows", async () => {
    const admin = await org.as("owner");
    const wf = await createWorkflow(admin, { name: `Strict ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 20, definition: def({ conditions: { signalTypes: ["funding"] }, actions: [{ type: "create_task", title: "Check it" }] }) });
    await activateWorkflow(admin, wf.id);
    const marketer = await org.as("marketer");
    const wrongType = await account();
    await reviewSignal(marketer, (await pendingSignal(wrongType.accountId, "hiring")).id, { decision: "accepted", reason: "Looks right." });
    const customer = await account();
    await setAccountStatus(admin, customer.accountId, "customer", "Signed contract");
    await reviewSignal(marketer, (await pendingSignal(customer.accountId)).id, { decision: "accepted", reason: "Looks right." });
    expect(await listRuns(marketer, runsQuery.parse({ workflowId: wf.id }))).toHaveLength(0);
    await pauseWorkflow(admin, wf.id);
    const paused = await account();
    await reviewSignal(marketer, (await pendingSignal(paused.accountId)).id, { decision: "accepted", reason: "Looks right." });
    expect(await listRuns(marketer, runsQuery.parse({ workflowId: wf.id }))).toHaveLength(0);
  });

  it("fires on new or rising intent only, and ignores stale back-fills", async () => {
    const admin = await org.as("owner");
    const topic = await createTopic(admin, { name: `Topic ${uniq()}`, keywords: [] });
    const wf = await createWorkflow(admin, { name: `Intent play ${uniq()}`, trigger: "intent_trend", maxRunsPerHour: 20, definition: def({ conditions: { intentTopicIds: [topic.id], minIntentScore: 50, trends: ["new", "rising"] }, actions: [{ type: "create_task", title: "Intent rising", assignTo: "unassigned" }] }) });
    await activateWorkflow(admin, wf.id);
    const a = await account();
    const day = 86_400_000;
    const base = { sourceType: "licensed_provider" as const, sourceName: "Test provider", accountId: a.accountId };
    await recordObservations(admin, { topicId: topic.id, observations: [{ ...base, score: 60, observedAt: new Date(Date.now() - 5 * day) }] }); // new -> fires
    await recordObservations(admin, { topicId: topic.id, observations: [{ ...base, score: 62, observedAt: new Date(Date.now() - 3 * day) }] }); // stable -> no
    await recordObservations(admin, { topicId: topic.id, observations: [{ ...base, score: 90, observedAt: new Date(Date.now() - day) }] }); // rising -> fires
    await recordObservations(admin, { topicId: topic.id, observations: [{ ...base, score: 95, observedAt: new Date(Date.now() - 9 * day) }] }); // back-fill -> no
    const runs = await listRuns(admin, runsQuery.parse({ workflowId: wf.id }));
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.status === "succeeded")).toBe(true);
  });

  it("versions, dry-runs without side effects, rolls back and enforces permissions", async () => {
    const admin = await org.as("owner");
    const marketer = await org.as("marketer");
    const wf = await createWorkflow(admin, { name: `Versioned ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 20, definition: def({ conditions: { minFitScore: 0 }, actions: [{ type: "create_task", title: "v1 task" }] }) });
    await expectCode(createWorkflow(marketer, { name: "x".repeat(5), trigger: "signal_accepted", maxRunsPerHour: 1, definition: def({ conditions: {}, actions: [{ type: "enrich_contacts" }] }) }), "FORBIDDEN");
    await expectCode(activateWorkflow(marketer, wf.id), "FORBIDDEN");
    expect((await saveVersion(admin, wf.id, { definition: def({ conditions: { minFitScore: 101 - 1 }, actions: [{ type: "create_task", title: "v2 task" }] }), note: "stricter" })).version).toBe(2);
    await activateWorkflow(admin, wf.id, { version: 2 });
    const a = await account();
    const before = await withTenant(org.organizationId, (tx) => tx.select().from(workflowRuns));
    const preview = await dryRun(marketer, wf.id, { accountId: a.accountId, signalType: "funding", confidence: 0.9 });
    expect(preview.version).toBe(2);
    expect(preview.matched).toBe(false); // no fit score of 99 on a brand-new account
    expect((await withTenant(org.organizationId, (tx) => tx.select().from(workflowRuns))).length).toBe(before.length);
    expect((await dryRun(marketer, wf.id, { accountId: a.accountId, version: 1 })).wouldRun).toEqual(["Create task \"v1 task\""]);
    await activateWorkflow(admin, wf.id, { version: 1 });
    expect((await getWorkflow(marketer, wf.id)).workflow.activeVersion).toBe(1);
    await expectCode(saveVersion(admin, wf.id, { definition: def({ conditions: { minIntentScore: 5 }, actions: [{ type: "create_task", title: "bad trigger mix" }] }) }), "VALIDATION_ERROR");
    await expectCode(createWorkflow(admin, { name: `Bad ref ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 5, definition: def({ conditions: {}, actions: [{ type: "add_to_audience", audienceId: crypto.randomUUID() }] }) }), "VALIDATION_ERROR");
  });

  it("rate-limits, dead-letters failures and retries them", async () => {
    const admin = await org.as("owner");
    const marketer = await org.as("marketer");
    const limited = await createWorkflow(admin, { name: `Limited ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 1, definition: def({ conditions: {}, actions: [{ type: "create_task", title: "Limited task" }] }) });
    await activateWorkflow(admin, limited.id);
    for (let i = 0; i < 2; i++) await reviewSignal(marketer, (await pendingSignal((await account()).accountId)).id, { decision: "accepted", reason: "Looks right." });
    const statuses = (await listRuns(marketer, runsQuery.parse({ workflowId: limited.id }))).map((r) => r.status).sort();
    expect(statuses).toEqual(["rate_limited", "succeeded"]);

    // A rule whose audience is archived after activation fails, retries up to the limit, then is dead-lettered.
    const audience = await createAudience(admin, { name: `Gone ${uniq()}`, kind: "static", criteria: {}, accountIds: [] });
    const failing = await createWorkflow(admin, { name: `Failing ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 20, definition: def({ conditions: {}, actions: [{ type: "add_to_audience", audienceId: audience.id }] }) });
    await activateWorkflow(admin, failing.id);
    await withTenant(org.organizationId, async (tx) => {
      await tx.delete(audienceListMembers).where(eq(audienceListMembers.audienceId, audience.id));
      await tx.execute(`update audience_lists set archived_at = now() where id = '${audience.id}'` as never);
    });
    await reviewSignal(marketer, (await pendingSignal((await account()).accountId)).id, { decision: "accepted", reason: "Looks right." });
    await drainRuns(org.organizationId);
    await drainRuns(org.organizationId);
    const [run] = await listRuns(marketer, runsQuery.parse({ workflowId: failing.id }));
    expect(run).toMatchObject({ status: "dead", attempts: 3, errorCode: "NOT_FOUND" });
    await expectCode(retryRun(marketer, run!.id), "FORBIDDEN");
    await retryRun(admin, run!.id);
    expect((await listRuns(marketer, runsQuery.parse({ workflowId: failing.id })))[0]).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("completes tasks with ownership rules and isolates tenants", async () => {
    const admin = await org.as("owner");
    const a = await account();
    const wf = await createWorkflow(admin, { name: `Tasks ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 20, definition: def({ conditions: {}, actions: [{ type: "create_task", title: `Mine ${uniq()}`, assignTo: { userId: admin.userId } }] }) });
    await activateWorkflow(admin, wf.id);
    const marketer = await org.as("marketer");
    await reviewSignal(marketer, (await pendingSignal(a.accountId)).id, { decision: "accepted", reason: "Looks right." });
    const task = (await listTasks(marketer, tasksQuery.parse({}))).find((t) => t.assignment === "teammate")!;
    await expectCode(completeTask(marketer, task.id), "FORBIDDEN");
    await completeTask(admin, task.id);
    expect((await listTasks(admin, tasksQuery.parse({ status: "done" }))).some((t) => t.id === task.id)).toBe(true);
    const other = await otherOrganization();
    expect(await listRuns(other, runsQuery.parse({}))).toHaveLength(0);
    expect(await listTasks(other, tasksQuery.parse({}))).toHaveLength(0);
    await expectCode(getWorkflow(other, wf.id), "NOT_FOUND");
  });
});

describe("account status and coverage-gap triggers", () => {
  const task = { type: "create_task", title: "Win-back review", assignTo: "unassigned" };
  async function live(trigger: "account_status_changed" | "contact_coverage_gap", definition: unknown) {
    const owner = await org.as("owner");
    const w = await createWorkflow(owner, { name: `Rule ${uniq()}`, trigger, maxRunsPerHour: 50, definition: def(definition) });
    await activateWorkflow(owner, w.id, {});
    return { owner, id: w.id };
  }
  const runsFor = (id: string) => withTenant(org.organizationId, (tx) => tx.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id)));

  it("fires when an account moves to a chosen status and records the change", async () => {
    const { id } = await live("account_status_changed", { conditions: { toStatuses: ["former_customer"] }, actions: [task] });
    const a = await account();
    const marketer = await org.as("marketer");
    await setAccountStatus(marketer, a.accountId, "former_customer", "Contract ended");
    const runs = await runsFor(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ accountId: a.accountId, status: "succeeded" });
    expect(runs[0]!.event).toMatchObject({ fromStatus: "prospect", toStatus: "former_customer" });
  });

  it("ignores other statuses and no-op changes", async () => {
    const { id } = await live("account_status_changed", { conditions: { toStatuses: ["former_customer"] }, actions: [task] });
    const a = await account();
    const marketer = await org.as("marketer");
    await setAccountStatus(marketer, a.accountId, "partner", "Reclassified");
    await setAccountStatus(marketer, a.accountId, "partner", "Same again");
    expect(await runsFor(id)).toHaveLength(0);
  });

  it("never acts on protected statuses, even when the rule asks for them", async () => {
    const { id } = await live("account_status_changed", { conditions: { toStatuses: ["customer", "excluded"] }, actions: [task] });
    const a = await account();
    const marketer = await org.as("marketer");
    await setAccountStatus(marketer, a.accountId, "customer", "Won");
    await setAccountStatus(marketer, a.accountId, "excluded", "Do not contact");
    expect(await runsFor(id)).toHaveLength(0);
  });

  it("rejects conditions and actions that do not fit the trigger", async () => {
    const owner = await org.as("owner");
    const mk = (trigger: "account_status_changed" | "contact_coverage_gap", definition: unknown) => createWorkflow(owner, { name: `Bad ${uniq()}`, trigger, maxRunsPerHour: 5, definition: def(definition) });
    await expectCode(mk("account_status_changed", { conditions: { signalTypes: ["funding"] }, actions: [task] }), "VALIDATION_ERROR");
    await expectCode(mk("contact_coverage_gap", { conditions: { toStatuses: ["prospect"] }, actions: [task] }), "VALIDATION_ERROR");
    await expectCode(mk("contact_coverage_gap", { conditions: {}, actions: [{ type: "enrich_contacts" }] }), "VALIDATION_ERROR"); // would loop
    await expectCode(createWorkflow(owner, { name: `Bad ${uniq()}`, trigger: "signal_accepted", maxRunsPerHour: 5, definition: def({ conditions: { toStatuses: ["prospect"] }, actions: [task] }) }), "VALIDATION_ERROR");
  });

  it("raises a coverage gap only when every provider answered and found nobody, once per day", async () => {
    const { setContactProviders } = await import("@/modules/integrations/providers");
    const { enrichAccountContacts } = await import("@/modules/enrichment/service");
    const { setWaterfall } = await import("@/modules/enrichment/service");
    const { id } = await live("contact_coverage_gap", { conditions: {}, actions: [{ type: "create_task", title: "Find contacts manually", assignTo: "unassigned" }] });
    const empty = { meta: { id: "empty-p", displayName: "e", simulated: false, capabilities: ["contact_enrichment" as const], costPerRecordUsd: 0, rateLimitPerMin: 60 }, async contacts() { return []; } };
    const broken = { meta: { ...empty.meta, id: "broken-p" }, async contacts(): Promise<never[]> { throw new Error("down"); } };
    try {
      const owner = await org.as("owner");
      const a = await account();
      setContactProviders([empty]);
      await setWaterfall(owner, { steps: [{ providerId: "empty-p", enabled: true }] });
      await enrichAccountContacts(org.organizationId, a.accountId, { runKey: `k-${uniq()}` });
      await enrichAccountContacts(org.organizationId, a.accountId, { runKey: `k-${uniq()}` });
      const runs = await runsFor(id);
      expect(runs.filter((r) => r.accountId === a.accountId)).toHaveLength(1); // same day, same account
      const b = await account();
      setContactProviders([broken]);
      await setWaterfall(owner, { steps: [{ providerId: "broken-p", enabled: true }] });
      await enrichAccountContacts(org.organizationId, b.accountId, { runKey: `k-${uniq()}` });
      expect((await runsFor(id)).filter((r) => r.accountId === b.accountId)).toHaveLength(0); // a provider error is not a finding
    } finally { setContactProviders(undefined); }
  });
});
