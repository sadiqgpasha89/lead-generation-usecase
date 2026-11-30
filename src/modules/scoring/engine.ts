import type { ScoreDimension, ScoringWeights } from "@/db/schema";
import { hashObject } from "@/lib/crypto";

/** Deterministic, versioned lead scoring. No model output influences points. */
export const SCORE_VERSION = "score-v1";
export const DEFAULT_WEIGHTS: ScoringWeights = { serviceFit: 25, industryFit: 15, buyingSignals: 25, personaFit: 15, dataConfidence: 10, engagement: 10 };

export type ScoreSignal = {
  id: string; type: string; status: string; confidence: number; strength: number;
  eventDate: Date | null; detectedAt: Date; expiresAt: Date; relevantServiceIds: string[]; evidenceCount: number;
};
export type ScoreContact = { id: string; jobTitle: string | null; verification: string; confidence: number };
export type ScoreInput = {
  serviceId: string;
  account: { countryCode: string | null; industry: string | null; employeeBand: string | null; technologies: string[]; status: string; domain: string | null; dataConfidence: number };
  icp: { markets: string[]; industries: string[]; employeeBands: string[]; personas: string[]; technologyIndicators: string[]; signalCategories: string[]; exclusions: string[]; weights: ScoringWeights };
  signals: ScoreSignal[];
  contacts: ScoreContact[];
  engagement: { positiveReplies: number; otherReplies: number; meetings: number };
  now: Date;
};
export type ScoreResult = {
  version: string; total: number; confidence: number; label: string; excluded: boolean;
  dimensions: ScoreDimension[]; explanation: string; evidenceIds: string[]; bestContactId: string | null; inputHash: string;
};

export function weightsAreValid(w: ScoringWeights): boolean {
  const values = Object.values(w);
  return values.length === 6 && values.every((v) => Number.isInteger(v) && v >= 0) && values.reduce((a, b) => a + b, 0) === 100;
}

export const scoreLabel = (total: number): string =>
  total >= 80 ? "Priority" : total >= 60 ? "Qualified for review" : total >= 40 ? "Nurture / monitor" : "Low priority";

const norm = (s: string): string => s.trim().toLowerCase();
const includes = (list: string[], value: string | null): boolean => value !== null && list.some((v) => norm(v) === norm(value));
const DAY = 86_400_000;
const clamp = (n: number): number => Math.max(0, Math.min(1, n));

export function recencyFactor(date: Date, now: Date): number {
  const days = (now.getTime() - date.getTime()) / DAY;
  if (days <= 30) return 1;
  if (days >= 180) return 0.25;
  return 1 - ((days - 30) / 150) * 0.75;
}

export function personaMatch(title: string | null, personas: string[]): number {
  if (!title) return 0;
  const t = norm(title);
  if (personas.some((p) => t === norm(p) || t.includes(norm(p)))) return 1;
  const words = new Set(t.split(/[^a-z]+/).filter((w) => w.length > 2 && !["head", "director", "chief", "officer", "manager", "lead"].includes(w)));
  return personas.some((p) => norm(p).split(/[^a-z]+/).some((w) => words.has(w))) ? 0.5 : 0;
}

const VERIFICATION_WEIGHT: Record<string, number> = { verified: 1, provider_reported: 0.7, unverified: 0.2, unknown: 0.1, stale: 0.2, disputed: 0, invalid: 0 };

export function computeScore(input: ScoreInput): ScoreResult {
  const { account, icp, now } = input;
  if (!weightsAreValid(icp.weights)) throw new Error("Score weights must be non-negative integers totalling 100.");
  const dim = (key: keyof ScoringWeights, label: string, fraction: number, explanation: string, evidenceIds: string[] = []): ScoreDimension => ({
    key, label, max: icp.weights[key], points: Math.round(clamp(fraction) * icp.weights[key]), explanation, evidenceIds,
  });

  const market = includes(icp.markets, account.countryCode);
  const techHits = account.technologies.filter((t) => includes(icp.technologyIndicators, t));
  const techTarget = Math.min(2, icp.technologyIndicators.length);
  const serviceFit = dim("serviceFit", "Service / ICP fit", (market ? 0.4 : 0) + (techTarget ? 0.6 * clamp(techHits.length / techTarget) : 0),
    `${market ? "Target market" : account.countryCode ? "Outside target markets" : "Market unknown"}; ${techHits.length ? `technology indicators: ${techHits.join(", ")}` : "no matching technology indicator recorded"}.`);

  const industry = includes(icp.industries, account.industry);
  const band = includes(icp.employeeBands, account.employeeBand);
  const industryFit = dim("industryFit", "Industry and account profile", (industry ? 2 / 3 : 0) + (band ? 1 / 3 : 0),
    `${industry ? `Industry matches (${account.industry})` : account.industry ? "Industry not targeted" : "Industry unknown"}; ${band ? "size band matches" : account.employeeBand ? "size band outside ICP" : "size band unknown"}.`);

  // Only reviewed, evidence-backed, unexpired signals relevant to this service contribute.
  const active = input.signals.filter((s) => s.status === "accepted" && s.evidenceCount > 0 && s.expiresAt > now && s.relevantServiceIds.includes(input.serviceId));
  let miss = 1;
  for (const s of active) {
    const value = s.confidence * s.strength * recencyFactor(s.eventDate ?? s.detectedAt, now) * (includes(icp.signalCategories, s.type) ? 1 : 0.5);
    miss *= 1 - clamp(value);
  }
  const pending = input.signals.filter((s) => s.status === "pending_review" && s.expiresAt > now).length;
  const buyingSignals = dim("buyingSignals", "Buying-signal strength and recency", 1 - miss,
    `${active.length} accepted signal(s) counted${pending ? `; ${pending} awaiting review are not counted` : ""}.`, active.map((s) => s.id));

  const ranked = input.contacts
    .filter((c) => c.verification !== "invalid" && c.verification !== "disputed")
    .map((c) => ({ c, match: personaMatch(c.jobTitle, icp.personas), quality: (VERIFICATION_WEIGHT[c.verification] ?? 0) * c.confidence }))
    .sort((a, b) => b.match - a.match || b.quality - a.quality || a.c.id.localeCompare(b.c.id));
  const best = ranked[0];
  const personaFit = dim("personaFit", "Decision-maker relevance", best?.match ?? 0,
    !best ? "No usable contact recorded." : best.match === 1 ? "A contact matches a target persona." : best.match > 0 ? "A contact partially matches a target persona." : "No contact matches the target personas.");

  const dataConfidence = dim("dataConfidence", "Contact and source confidence", best ? (account.dataConfidence + best.quality) / 2 : account.dataConfidence / 2,
    `Account source confidence ${Math.round(account.dataConfidence * 100)}%; ${best ? `best contact is ${best.c.verification.replace("_", " ")}` : "no contact"}.`);

  const e = input.engagement;
  const engagement = dim("engagement", "First-party engagement", e.meetings ? 1 : e.positiveReplies ? 0.8 : e.otherReplies ? 0.2 : 0,
    e.meetings || e.positiveReplies || e.otherReplies ? `${e.positiveReplies} positive repl(ies), ${e.meetings} meeting(s).` : "No first-party engagement recorded.");

  const dimensions = [serviceFit, industryFit, buyingSignals, personaFit, dataConfidence, engagement];
  const total = dimensions.reduce((sum, d) => sum + d.points, 0);
  const excluded = ["customer", "competitor", "partner", "excluded", "archived"].includes(account.status)
    || icp.exclusions.some((x) => [account.industry, account.domain, account.countryCode].some((v) => v !== null && norm(v) === norm(x)));
  const completeness = [account.countryCode, account.industry, account.employeeBand, account.technologies.length || null, best ?? null, active.length || null].filter((v) => v !== null).length / 6;
  const confidence = Math.round(clamp(completeness * 0.5 + account.dataConfidence * 0.25 + (best?.quality ?? 0) * 0.25) * 1000) / 1000;
  const top = [...dimensions].sort((a, b) => b.points - a.points).filter((d) => d.points > 0).slice(0, 2).map((d) => d.label.toLowerCase());
  const gaps = dimensions.filter((d) => d.points === 0 && d.max > 0).map((d) => d.label.toLowerCase());
  const label = excluded ? "Excluded" : scoreLabel(total);
  const explanation = excluded
    ? "Excluded by account status or ICP exclusion rules; the score does not permit outreach."
    : `${total}/100 (${label}). ${top.length ? `Strongest: ${top.join(" and ")}.` : "No dimension has supporting data."}${gaps.length ? ` No points for: ${gaps.join(", ")}.` : ""} A score is a prioritisation aid, not proof of purchase intent.`;
  const inputHash = hashObject({ ...input, now: now.toISOString().slice(0, 10), version: SCORE_VERSION });
  return { version: SCORE_VERSION, total, confidence, label, excluded, dimensions, explanation, evidenceIds: active.map((s) => s.id), bestContactId: best?.c.id ?? null, inputHash };
}
