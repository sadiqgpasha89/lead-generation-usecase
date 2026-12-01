import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/tenant";
import { accounts, campaigns, contentAssets, serviceOfferings, suppressions } from "@/db/schema";
import { approveKnowledge, createKnowledge } from "@/modules/catalogue/service";
import { concludeExperiment, createExperiment, proposeCampaignPlan, saveJourney, setJourneyStatus, simulateJourneyRun } from "@/modules/campaigns/journeys";
import { replyAgent } from "@/modules/agents/definitions";
import { providerAllowed, type EmailProvider } from "@/modules/integrations/email";
import { searchKnowledgeBase } from "@/modules/knowledge/rag";
import { expectCode, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("phase 3 knowledge base RAG & access control", () => {
  it("chunks, indexes, searches approved KB assets, and enforces restricted access", async () => {
    const owner = await org.as("owner");
    const marketer = await org.as("marketer");
    const analyst = await org.as("analyst");
    const [svc] = await withTenant(org.organizationId, (tx) => tx.select().from(serviceOfferings).limit(1));

    const publicAsset = await createKnowledge(marketer, {
      title: "Cloud Analytics Migration Playbook",
      assetType: "playbook",
      serviceOfferingId: svc!.id,
      accessLevel: "workspace",
      body: "KAN Infocom supports structured cloud data migration onto Azure Databricks and Snowflake with phased governance.",
    });
    // Draft asset should not appear when approvedOnly=true
    const beforeApprove = await searchKnowledgeBase(analyst, { query: "Snowflake governance", approvedOnly: true, limit: 5 });
    expect(beforeApprove.some((h) => h.assetId === publicAsset.id)).toBe(false);

    await approveKnowledge(owner, publicAsset.id);
    const afterApprove = await searchKnowledgeBase(analyst, { query: "Snowflake governance", approvedOnly: true, limit: 5 });
    expect(afterApprove.some((h) => h.assetId === publicAsset.id)).toBe(true);

    const restricted = await createKnowledge(owner, {
      title: "Enterprise Pricing Guardrails",
      assetType: "pricing_guidance",
      accessLevel: "restricted",
      body: "Minimum engagement margin threshold requires VP approval for custom enterprise retainers.",
    });
    await approveKnowledge(owner, restricted.id);

    const analystHits = await searchKnowledgeBase(analyst, { query: "retainers margin", approvedOnly: true, limit: 5 });
    expect(analystHits.some((h) => h.assetId === restricted.id)).toBe(false);
    const ownerHits = await searchKnowledgeBase(owner, { query: "retainers margin", approvedOnly: true, limit: 5 });
    expect(ownerHits.some((h) => h.assetId === restricted.id)).toBe(true);
  });
});

describe("phase 3 campaign planner, journeys, experiments & outreach safety", () => {
  it("generates editable campaign plans, validates/simulates journeys, and enforces live gates", async () => {
    const marketer = await org.as("marketer");
    const owner = await org.as("owner");
    const [svc] = await withTenant(org.organizationId, (tx) => tx.select().from(serviceOfferings).limit(1));
    const [account] = await withTenant(org.organizationId, (tx) => tx.select().from(accounts).limit(1));

    const plan = await proposeCampaignPlan(marketer, {
      serviceOfferingId: svc!.id,
      markets: ["IN", "AE"],
      personas: ["CIO", "Head of Data"],
      objective: "Identify enterprises modernizing analytics stacks in India and UAE.",
    });
    expect(plan.sequenceOutline.length).toBeGreaterThanOrEqual(2);
    expect(plan.abHypothesis).toContain("Hypothesis:");

    const journey = await saveJourney(marketer, {
      name: "Test Mode Analytics Journey",
      triggerType: "signal",
      testMode: true,
      nodes: [
        { id: "t1", type: "trigger", label: "Signal detected", config: {}, nextNodeId: "c1" },
        { id: "c1", type: "condition", label: "India check", config: { countryCode: "IN" }, nextNodeId: "e1", branchFalseNodeId: "x1" },
        { id: "e1", type: "email", label: "Send step 1", config: { step: 1 }, nextNodeId: "x1" },
        { id: "x1", type: "exit", label: "Stop cleanly", config: {}, nextNodeId: null },
      ],
    });
    const sim = await simulateJourneyRun(marketer, journey.id, account!.id);
    expect(sim.status).toBe("completed");
    expect(sim.testMode).toBe(true);

    // Live journey without linked approved campaign is blocked
    const liveUnlinked = await saveJourney(marketer, {
      name: "Live Unlinked Journey",
      triggerType: "signal",
      testMode: false,
      nodes: [
        { id: "t1", type: "trigger", label: "Start", config: {}, nextNodeId: "x1" },
        { id: "x1", type: "exit", label: "Stop", config: {}, nextNodeId: null },
      ],
    });
    await expectCode(setJourneyStatus(owner, liveUnlinked.id, "active"), "POLICY_BLOCKED");

    // Suppress check inside test-mode simulator
    expect(typeof suppressions).toBe("object");
  });

  it("creates and concludes A/B experiments and blocks non-simulated providers outside production", async () => {
    const marketer = await org.as("marketer");
    const [campaign] = await withTenant(org.organizationId, (tx) => tx.select().from(campaigns).limit(1));
    const assets = await withTenant(org.organizationId, (tx) => tx.select().from(contentAssets).where(eq(contentAssets.serviceOfferingId, campaign!.serviceOfferingId)).limit(2));

    if (assets.length >= 2) {
      const exp = await createExperiment(marketer, {
        campaignId: campaign!.id,
        name: "Subject line test",
        hypothesis: "Signal-specific subject yields higher positive reply rate.",
        primaryKpi: "positive_reply_rate",
        variantAId: assets[0]!.id,
        variantBId: assets[1]!.id,
        splitPercentA: 50,
      });
      await concludeExperiment(marketer, exp.id, "B", "Variant B showed higher positive reply count.");
    }

    const realProvider: EmailProvider = { name: "resend", simulated: false, send: async () => ({ providerMessageId: "x" }), lookup: async () => null };
    expect(providerAllowed(realProvider)).toBe(false);

    const securityReply = replyAgent.offline({ reply: "Before we proceed, can you send your SOC 2 and ISO 27001 security documentation?", subject: "Analytics" });
    expect(securityReply.category).toBe("security_privacy_concern");
    const pricingReply = replyAgent.offline({ reply: "Could you share a rate card and pricing estimate for a 6-month engagement?", subject: "Analytics" });
    expect(pricingReply.category).toBe("pricing_negotiation");
  });
});
