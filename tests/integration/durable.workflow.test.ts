import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { waitForSleep } from "@workflow/vitest";
import { start } from "workflow/api";
import { systemDb } from "@/db/client";
import { accountFacts, accounts, agentRuns, campaigns, discoveryRuns, outreachMessages } from "@/db/schema";
import { createRun } from "@/modules/agents/runtime";
import { researchAccountWorkflow } from "@/workflows";
import { outreachSequenceWorkflow } from "@/workflows/outreach";
import { seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("durable workflows", () => {
  it("runs account research through the workflow runtime and replays safely", async () => {
    const [account] = await systemDb().select().from(accounts).where(and(eq(accounts.organizationId, org.organizationId), eq(accounts.primaryDomain, "harbourlight.example")));
    const factsBefore = await systemDb().$count(accountFacts, eq(accountFacts.accountId, account!.id));
    const { id } = await createRun(org.organizationId, { workflowName: "researchAccount", idempotencyKey: "durable-test" });
    const run = await start(researchAccountWorkflow, [org.organizationId, id, account!.id]);
    await run.returnValue;
    const [tracked] = await systemDb().select().from(agentRuns).where(eq(agentRuns.id, id));
    expect(tracked!.status).toBe("succeeded");
    expect(await systemDb().$count(accountFacts, eq(accountFacts.accountId, account!.id))).toBe(factsBefore);
  });

  it("drives a sequence and then sleeps durably until the next step is due", async () => {
    const [campaign] = await systemDb().select().from(campaigns).where(and(eq(campaigns.organizationId, org.organizationId), eq(campaigns.status, "active")));
    expect(await systemDb().$count(outreachMessages, and(eq(outreachMessages.campaignId, campaign!.id), eq(outreachMessages.status, "queued")))).toBeGreaterThan(0);
    const run = await start(outreachSequenceWorkflow, [org.organizationId, campaign!.id]);
    expect(await waitForSleep(run)).toBeTruthy();
    await run.cancel();
    await expect.poll(() => run.status, { timeout: 30_000 }).toBe("cancelled");
  });

  it("runs a discovery search as a durable workflow and records the result on the run", async () => {
    const marketer = await org.as("marketer");
    const { requestDiscoveryRun } = await import("@/workflows/jobs");
    const { discoveryCriteriaSchema } = await import("@/modules/discovery/service");
    const run = await requestDiscoveryRun(marketer, { criteria: discoveryCriteriaSchema.parse({ markets: ["AE"], excludeExisting: false, limit: 5 }), autoImport: false });
    expect(run.status).toBe("queued"); // the request itself returned before any provider call
    const [done] = await systemDb().select().from(discoveryRuns).where(eq(discoveryRuns.id, run.id));
    expect(done!.status).toBe("completed");
    expect(done!.totalFound).toBeGreaterThan(0);
  });
});
