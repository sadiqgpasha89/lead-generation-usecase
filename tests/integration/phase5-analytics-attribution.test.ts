import { beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/tenant";
import { accounts } from "@/db/schema";
import { computeAttribution, getAttributionReport, listAgentEvaluations, recordTouch, runBaselineAgentEvaluations, syncWorkspaceTouches } from "@/modules/analytics/attribution";
import { analytics, analyticsQuery } from "@/modules/analytics/service";
import { expectCode, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("phase 5 attribution models & completeness", () => {
  it("computes first-touch, last-touch, and linear multi-touch attribution accurately", () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const t1 = new Date("2026-01-05T00:00:00Z");
    const t2 = new Date("2026-01-10T00:00:00Z");
    const touches = [
      { accountId: "a1", channel: "buying_signal", sourceName: "hiring", touchType: "signal", occurredAt: t0 },
      { accountId: "a1", channel: "outbound_email", sourceName: "Camp 1", touchType: "outreach_sent", occurredAt: t1 },
    ];
    const opps = [{ id: "o1", accountId: "a1", stage: "discovery", estimatedValue: 100_000, currency: "INR", createdAt: t2 }];

    const first = computeAttribution(touches, opps, "first_touch");
    expect(first.channels.find((c) => c.channel === "buying_signal")?.attributedValue).toBe(100_000);
    expect(first.channels.find((c) => c.channel === "outbound_email")?.attributedValue).toBe(0);

    const last = computeAttribution(touches, opps, "last_touch");
    expect(last.channels.find((c) => c.channel === "outbound_email")?.attributedValue).toBe(100_000);

    const linear = computeAttribution(touches, opps, "linear");
    expect(linear.channels.find((c) => c.channel === "buying_signal")?.attributedValue).toBe(50_000);
    expect(linear.channels.find((c) => c.channel === "outbound_email")?.attributedValue).toBe(50_000);
    expect(linear.coverage.attributionCoverage).toBe(1);
    expect(linear.coverage.disclosures.length).toBeGreaterThanOrEqual(2);
  });

  it("records touches idempotently, syncs workspace history, and exposes conversion rates", async () => {
    const owner = await org.as("owner");
    const [acc] = await withTenant(org.organizationId, (tx) => tx.select().from(accounts).limit(1));
    const key = `test-touch-${Date.now()}`;
    const first = await withTenant(org.organizationId, (tx) => recordTouch(tx, org.organizationId, {
      idempotencyKey: key, accountId: acc!.id, touchType: "signal", channel: "buying_signal", sourceName: "rfp", occurredAt: new Date(),
    }));
    const second = await withTenant(org.organizationId, (tx) => recordTouch(tx, org.organizationId, {
      idempotencyKey: key, accountId: acc!.id, touchType: "signal", channel: "buying_signal", sourceName: "rfp", occurredAt: new Date(),
    }));
    expect(first).toBe(true);
    expect(second).toBe(false);

    await syncWorkspaceTouches(owner);
    const report = await getAttributionReport(owner, "linear");
    expect(report.coverage.totalTouches).toBeGreaterThan(0);

    const summary = await analytics(owner, analyticsQuery.parse({}));
    expect(summary.conversion).toHaveProperty("discoveredToQualified");
    expect(summary.conversion).toHaveProperty("opportunityToWin");
  });
});

describe("phase 5 agent evaluation framework", () => {
  it("runs baseline evaluations across all 5 core specialists and enforces RBAC", async () => {
    const owner = await org.as("owner");
    const analyst = await org.as("analyst");
    await expectCode(runBaselineAgentEvaluations(analyst), "FORBIDDEN");

    const results = await runBaselineAgentEvaluations(owner);
    expect(results).toHaveLength(5);
    expect(results.every((r) => r.groundednessScore === 1 && r.schemaValidityRate === 1)).toBe(true);

    const stored = await listAgentEvaluations(analyst);
    expect(stored.length).toBeGreaterThanOrEqual(5);
  });
});
