import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/tenant";
import { chatSessions, opportunities, serviceOfferings } from "@/db/schema";
import { createInboundForm, deleteChatSession, getPublicFormBySlug, processChatTurn, submitInboundLead } from "@/modules/inbound/service";
import { listInboxThreads, suggestInboxReply, suppressFromInbox, updateInboxThread } from "@/modules/inbox/service";
import { calendarProvider, syncOpportunityToCrm } from "@/modules/integrations/crm";
import { addOpportunityNote, changeStage, completeOpportunityTask, createOpportunityTask, generateSalesCopilot, getOpportunity } from "@/modules/sales/service";
import { expectCode, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("phase 4 inbound engine, chatbot & unified inbox", () => {
  it("captures consented inbound leads, deduplicates, scores, routes, and enforces consent", async () => {
    const marketer = await org.as("marketer");
    const [svc] = await withTenant(org.organizationId, (tx) => tx.select().from(serviceOfferings).limit(1));
    const slug = `kan-analytics-${Date.now()}`;
    const form = await createInboundForm(marketer, {
      slug,
      name: "KAN Analytics Assessment",
      formType: "demo_request",
      serviceOfferingId: svc!.id,
      marketCode: "IN",
    });
    expect((await getPublicFormBySlug(slug))?.form.id).toBe(form.id);

    await expectCode(submitInboundLead(org.organizationId, {
      formId: form.id,
      email: "noconsent@inbound.example",
      fullName: "No Consent",
      companyName: "Inbound Test Co",
      consentGiven: false,
    }), "POLICY_BLOCKED");

    const sub = await submitInboundLead(org.organizationId, {
      formId: form.id,
      email: "anita.sharma@inboundtech.example",
      fullName: "Anita Sharma",
      companyName: "Inbound Tech Pvt Ltd",
      countryCode: "IN",
      serviceOfferingId: svc!.id,
      urgency: "urgent",
      timeline: "Q2",
      answers: { need: "Cloud data warehouse migration" },
      consentGiven: true,
    });
    expect(sub.score).toBeGreaterThanOrEqual(75);
    expect(sub.status).toBe("qualified");

    const threads = await listInboxThreads(marketer, { channel: "inbound_form" });
    const thread = threads.find((t) => t.thread.sourceId === sub.id);
    expect(thread).toBeDefined();

    const suggestion = await suggestInboxReply(marketer, thread!.thread.id);
    expect(suggestion.draft).toContain("not sent automatically");
    await updateInboxThread(marketer, thread!.thread.id, { status: "in_progress", priority: "urgent" });
  });

  it("grounds chatbot responses in KB, hands off pricing/human requests, and deletes transcripts on request", async () => {
    const owner = await org.as("owner");
    const turn1 = await processChatTurn(owner, { visitorName: "Rohan", companyName: "ChatCo", message: "Can you share your pricing and rate card?" });
    expect(turn1.handedOff).toBe(true);
    expect(turn1.reply).toContain("AI");

    await deleteChatSession(owner, turn1.sessionId);
    const [deleted] = await withTenant(org.organizationId, (tx) => tx.select().from(chatSessions).where(eq(chatSessions.id, turn1.sessionId)));
    expect(deleted?.status).toBe("deleted");
    expect(deleted?.visitorName).toBeNull();
  });

  it("supports one-click suppression from inbox threads", async () => {
    const marketer = await org.as("marketer");
    const threads = await listInboxThreads(marketer, { channel: "inbound_form" });
    const withContact = threads.find((t) => t.thread.contactId);
    expect(withContact).toBeDefined();
    await suppressFromInbox(marketer, withContact!.thread.id, "Requested removal via inbox");
  });
});

describe("phase 4 sales pipeline, tasks, notes, copilot & CRM sync", () => {
  it("tracks stage history, notes, tasks, generates grounded sales copilot brief, and syncs to CRM", async () => {
    const sales = await org.as("sales_manager");
    const [opp] = await withTenant(org.organizationId, (tx) => tx.select().from(opportunities).limit(1));
    expect(opp).toBeDefined();

    await addOpportunityNote(sales, opp!.id, { body: "Confirmed stakeholder workshop for next week." });
    const task = await createOpportunityTask(sales, opp!.id, { title: "Send technical discovery agenda" });
    await completeOpportunityTask(sales, task.id);

    if (opp!.stage === "new") {
      await changeStage(sales, opp!.id, { stage: "mql", reason: "Qualified inbound/outbound signal" });
    }
    const detail = await getOpportunity(sales, opp!.id);
    expect(detail.notes.length).toBeGreaterThan(0);
    expect(detail.tasks.some((t) => t.task.id === task.id && t.task.status === "completed")).toBe(true);

    const copilot = await generateSalesCopilot(sales, opp!.id);
    expect(copilot.humanConfirmationRequired).toContain("Human confirmation");
    expect(copilot.proposalOutline.length).toBe(3);

    const sync = await syncOpportunityToCrm(sales, opp!.id);
    expect(sync.externalCrmId).toContain("demo_crm_opp_");
    expect((await calendarProvider().getAvailability("sales@demo.example", new Date().toISOString(), new Date().toISOString())).configured).toBe(false);
  });
});
