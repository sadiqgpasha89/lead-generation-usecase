import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { approvals, campaigns, outreachMessages } from "@/db/schema";
import { updateSettings } from "@/modules/admin/service";
import { activateCampaign, changeCampaignState, decideApproval, getCampaign, listCampaigns, saveCampaign, submitCampaign } from "@/modules/campaigns/service";
import { getContent, saveRevision } from "@/modules/content/service";
import { mockEmail, setEmailProvider } from "@/modules/integrations/email";
import { processCampaign } from "@/modules/outreach/service";
import { expectCode, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

const later = () => new Date(Date.now() + 7 * 3_600_000);
const live = async () => (await systemDb().select().from(campaigns).where(and(eq(campaigns.organizationId, org.organizationId), eq(campaigns.status, "active"))))[0]!;

describe("approval gates", () => {
  const pending = async () => (await systemDb().select().from(approvals).where(and(eq(approvals.organizationId, org.organizationId), eq(approvals.status, "pending"))))[0]!;
  it("forbids unapproved activation and self-approval", async () => {
    const request = await pending();
    await expectCode(activateCampaign(await org.as("marketing_manager"), request.objectId), "APPROVAL_REQUIRED");
    const marketer = await org.as("marketer");
    await expectCode(decideApproval(marketer, request.id, { decision: "approved", reason: "mine" }), "FORBIDDEN");
    await expectCode(decideApproval({ ...marketer, role: "marketing_manager" }, request.id, { decision: "approved", reason: "mine" }), "FORBIDDEN");
  });
  it("invalidates approval and withdraws queued mail when content changes", async () => {
    const marketer = await org.as("marketer");
    const campaign = await live();
    expect((await getCampaign(marketer, campaign.id)).approvalCurrent).toBe(true);
    const assetId = campaign.channelConfig.steps[0]!.contentAssetId;
    const { revision } = await getContent(marketer, assetId);
    await saveRevision(marketer, assetId, { subject: revision.subject, body: `${revision.body}\nOne more line.`, claimIds: revision.claimIds });
    const after = await getCampaign(marketer, campaign.id);
    expect(after.campaign.status).toBe("draft");
    expect(after.approvals[0]!.approval.status).toBe("stale");
    expect((await systemDb().select().from(outreachMessages).where(and(eq(outreachMessages.campaignId, campaign.id), inArray(outreachMessages.status, ["queued", "deferred"])))).length).toBe(0);
    await expectCode(submitCampaign(marketer, campaign.id), "POLICY_BLOCKED");
  });
  it("voids a pending approval when sending policy changes", async () => {
    const owner = await org.as("owner");
    const request = await pending();
    const { settings } = await getCampaign(owner, request.objectId);
    await updateSettings(owner, { ...settings, dailySendCap: settings.dailySendCap - 1, reason: "Tighter limit" });
    await expectCode(decideApproval(await org.as("marketing_manager"), request.id, { decision: "approved", reason: "ok then" }), "CONFLICT");
  });
  it("runs submit, approve, activate and pause for a revised campaign", async () => {
    const [marketer, manager] = [await org.as("marketer"), await org.as("marketing_manager")];
    const draft = (await listCampaigns(marketer)).find((c) => c.campaign.name.startsWith("Cloud"))!.campaign;
    expect(draft.status).toBe("draft");
    await saveCampaign(marketer, { name: draft.name, objective: draft.objective, serviceOfferingId: draft.serviceOfferingId, icpVersionId: draft.icpVersionId, markets: ["IN", "AE"], minScore: 40, personas: [], dailyCap: 30, sendWindowStartHour: 0, sendWindowEndHour: 24, businessDaysOnly: false, steps: draft.channelConfig.steps }, draft.id);
    const { approvalId } = await submitCampaign(marketer, draft.id);
    await decideApproval(manager, approvalId, { decision: "approved", reason: "Reviewed" });
    const { queued: n } = await activateCampaign(manager, draft.id);
    expect(n).toBeGreaterThan(0);
    await expectCode(activateCampaign(manager, draft.id), "APPROVAL_REQUIRED");
    await changeCampaignState(manager, draft.id, "pause", "Checking");
    let calls = 0;
    setEmailProvider({ ...mockEmail, send: async (m) => { calls++; return mockEmail.send(m); } });
    await processCampaign(org.organizationId, draft.id, later());
    expect(calls).toBe(0);
    setEmailProvider(undefined);
    await changeCampaignState(manager, draft.id, "resume", "Fine");
  });
});
