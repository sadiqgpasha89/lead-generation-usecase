import { describe, expect, it } from "vitest";
import { computeScoreV2, DEFAULT_THRESHOLDS, DEFAULT_WEIGHTS_V2, SCORE_VERSION_V2, thresholdsAreValid, weightsV2AreValid, type ScoreInputV2 } from "@/modules/scoring/engine";

const now = new Date("2026-06-01T00:00:00Z");
const day = 86_400_000;

const inputV2 = (over: Partial<ScoreInputV2> = {}): ScoreInputV2 => ({
  serviceId: "svc",
  now,
  account: { countryCode: "IN", industry: "Logistics", employeeBand: "1001-5000", technologies: ["Power BI", "Azure"], status: "prospect", domain: "co.example", dataConfidence: 0.9 },
  icp: {
    markets: ["IN", "AE"],
    industries: ["Logistics"],
    employeeBands: ["1001-5000"],
    personas: ["Head of Data", "CIO"],
    technologyIndicators: ["Power BI", "Azure"],
    signalCategories: ["cloud_migration"],
    exclusions: [],
    weights: DEFAULT_WEIGHTS_V2,
    thresholds: DEFAULT_THRESHOLDS,
  },
  signals: [{
    id: "sig-1", type: "cloud_migration", status: "accepted", confidence: 0.9, strength: 0.9,
    eventDate: new Date(now.getTime() - 4 * day), detectedAt: now, expiresAt: new Date(now.getTime() + 90 * day),
    relevantServiceIds: ["svc"], evidenceCount: 1,
  }],
  contacts: [{ id: "c1", jobTitle: "Head of Data", verification: "verified", confidence: 0.9 }],
  engagement: { positiveReplies: 1, otherReplies: 0, meetings: 0 },
  ...over,
});

describe("score-v2 8-dimension explainable scoring", () => {
  it("validates 8-dimension weights and threshold ordering", () => {
    expect(weightsV2AreValid(DEFAULT_WEIGHTS_V2)).toBe(true);
    expect(weightsV2AreValid({ ...DEFAULT_WEIGHTS_V2, icpFit: 21 })).toBe(false);
    expect(thresholdsAreValid(DEFAULT_THRESHOLDS)).toBe(true);
    expect(thresholdsAreValid({ priority: 60, qualified: 70, nurture: 40 })).toBe(false);
  });

  it("produces 8 dimensions summing to total and surfaces missing-data penalties", () => {
    const full = computeScoreV2(inputV2());
    expect(full.version).toBe(SCORE_VERSION_V2);
    expect(full.dimensions).toHaveLength(8);
    expect(full.total).toBe(full.dimensions.reduce((s, d) => s + d.points, 0));
    expect(full.label).toBe("Sales-ready");

    const sparse = computeScoreV2(inputV2({
      account: { countryCode: null, industry: null, employeeBand: null, technologies: [], status: "prospect", domain: null, dataConfidence: 0.2 },
      signals: [],
      contacts: [],
      engagement: { positiveReplies: 0, otherReplies: 0, meetings: 0 },
    }));
    expect(sparse.total).toBeLessThan(20);
    expect(sparse.explanation).toContain("Missing data:");
    expect(sparse.label).toBe("Research");
  });

  it("separates signal freshness from signal strength and respects custom threshold bands", () => {
    const fresh = computeScoreV2(inputV2());
    const staleSignal = computeScoreV2(inputV2({
      signals: [{
        id: "sig-old", type: "cloud_migration", status: "accepted", confidence: 0.9, strength: 0.9,
        eventDate: new Date(now.getTime() - 165 * day), detectedAt: now, expiresAt: new Date(now.getTime() + 10 * day),
        relevantServiceIds: ["svc"], evidenceCount: 1,
      }],
    }));
    const freshPts = fresh.dimensions.find((d) => d.key === "signalFreshness")!.points;
    const stalePts = staleSignal.dimensions.find((d) => d.key === "signalFreshness")!.points;
    expect(stalePts).toBeLessThan(freshPts);

    const highBar = computeScoreV2(inputV2({
      icp: { ...inputV2().icp, thresholds: { priority: 98, qualified: 85, nurture: 50 } },
    }));
    expect(["MQL / Qualified", "Sales-ready"]).toContain(highBar.label);
    if (highBar.total < 98 && highBar.total >= 85) expect(highBar.label).toBe("MQL / Qualified");
  });
});
