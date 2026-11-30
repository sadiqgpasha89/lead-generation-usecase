import { describe, expect, it } from "vitest";
import { computeScore, DEFAULT_WEIGHTS, recencyFactor, scoreLabel, weightsAreValid, type ScoreInput, type ScoreSignal } from "@/modules/scoring/engine";

const now = new Date("2026-06-01T00:00:00Z");
const day = 86_400_000;
const signal = (over: Partial<ScoreSignal> = {}): ScoreSignal => ({ id: "s1", type: "hiring", status: "accepted", confidence: 0.9, strength: 0.9, eventDate: new Date(now.getTime() - 5 * day), detectedAt: now, expiresAt: new Date(now.getTime() + 30 * day), relevantServiceIds: ["svc"], evidenceCount: 1, ...over });
const input = (over: Partial<ScoreInput> = {}): ScoreInput => ({
  serviceId: "svc", now,
  account: { countryCode: "IN", industry: "Retail", employeeBand: "501-1000", technologies: ["Power BI", "SAP"], status: "prospect", domain: "a.example", dataConfidence: 0.8 },
  icp: { markets: ["IN"], industries: ["Retail"], employeeBands: ["501-1000"], personas: ["Head of Data"], technologyIndicators: ["Power BI", "SAP"], signalCategories: ["hiring"], exclusions: [], weights: DEFAULT_WEIGHTS },
  signals: [signal()], contacts: [{ id: "c1", jobTitle: "Head of Data", verification: "verified", confidence: 0.9 }],
  engagement: { positiveReplies: 0, otherReplies: 0, meetings: 0 }, ...over,
});
const points = (r: ReturnType<typeof computeScore>, key: string) => r.dimensions.find((d) => d.key === key)!.points;

describe("lead scoring", () => {
  it("is deterministic and sums its dimensions", () => {
    const a = computeScore(input());
    expect(a).toEqual(computeScore(input()));
    expect(a.total).toBe(a.dimensions.reduce((s, d) => s + d.points, 0));
    expect(a.total).toBeLessThanOrEqual(100);
    expect(a.evidenceIds).toEqual(["s1"]);
  });
  it("gives no points for missing data and reports lower confidence", () => {
    const r = computeScore(input({ account: { countryCode: null, industry: null, employeeBand: null, technologies: [], status: "prospect", domain: null, dataConfidence: 0.3 }, signals: [], contacts: [] }));
    for (const key of ["serviceFit", "industryFit", "buyingSignals", "personaFit", "engagement"]) expect(points(r, key)).toBe(0);
    expect(r.confidence).toBeLessThan(computeScore(input()).confidence);
  });
  it.each([
    ["pending review", { status: "pending_review" }], ["rejected", { status: "rejected" }], ["without evidence", { evidenceCount: 0 }],
    ["expired", { expiresAt: new Date(now.getTime() - day) }], ["for another service", { relevantServiceIds: ["other"] }],
  ] as const)("ignores a signal that is %s", (_name, over) => {
    expect(points(computeScore(input({ signals: [signal({ ...over } as Partial<ScoreSignal>)] })), "buyingSignals")).toBe(0);
  });
  it("discounts old signals", () => {
    const old = computeScore(input({ signals: [signal({ eventDate: new Date(now.getTime() - 170 * day) })] }));
    expect(points(old, "buyingSignals")).toBeLessThan(points(computeScore(input()), "buyingSignals"));
    expect(recencyFactor(new Date(now.getTime() - 400 * day), now)).toBe(0.25);
  });
  it("marks excluded accounts regardless of score", () => {
    for (const status of ["customer", "competitor"]) expect(computeScore(input({ account: { ...input().account, status } })).excluded).toBe(true);
    expect(computeScore(input({ icp: { ...input().icp, exclusions: ["a.example"] } })).label).toBe("Excluded");
  });
  it("rejects weights that do not total 100", () => {
    expect(weightsAreValid({ ...DEFAULT_WEIGHTS, engagement: 11 })).toBe(false);
    expect(() => computeScore(input({ icp: { ...input().icp, weights: { ...DEFAULT_WEIGHTS, engagement: 11 } } }))).toThrow();
  });
  it("labels thresholds", () => expect([80, 60, 40, 39].map(scoreLabel)).toEqual(["Priority", "Qualified for review", "Nurture / monitor", "Low priority"]));
});
