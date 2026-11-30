import type { Claim, QaFlag, QaResult } from "@/db/schema";

export const PLACEHOLDERS = ["first_name", "company", "sender_name"] as const;

const RISKY: [string, RegExp, QaFlag["severity"], string][] = [
  ["GUARANTEE", /\bguarantee[sd]?\b|\brisk[- ]free\b/i, "block", "Guarantees are not permitted."],
  ["CERTIFICATION", /\bcertifi(ed|cation)\b|\baccredit(ed|ation)\b|\b(gold|premier|official) partner\b|\bpartnership with\b/i, "block", "Certification or partnership claim without an approved source."],
  ["SUPERLATIVE", /\b(best|leading|number one|world[- ]class|unmatched)\b|#1\b/i, "review", "Superlative claim needs substantiation."],
  ["PRICING", /[$€£₹]\s?\d|\b(usd|inr|aed)\s?\d|\bfree of charge\b|\bdiscount\b/i, "block", "Pricing or discount statement."],
  ["METRIC", /\b\d+(\.\d+)?\s?(%|percent\b|x\b)/i, "block", "Performance metric without an approved source."],
  ["CUSTOMER_REFERENCE", /\bour (client|customer)s? (include|such as|like)\b|\bcase stud(y|ies)\b|\btrusted by\b/i, "block", "Customer reference or case study without an approved source."],
  ["URGENCY", /\bact now\b|\blast chance\b|\blimited time\b|\burgent\b|\bexpires (today|soon)\b/i, "block", "Deceptive urgency."],
  ["PERSONAL_INFERENCE", /\b(i (saw|noticed) you personally|your (family|health|religion))\b/i, "block", "Intrusive or sensitive personalisation."],
];

/** Deterministic content checks. A "reject" verdict cannot be approved; "revise" needs a conscious reviewer decision. */
export function reviewContent(input: { subject: string; body: string; claimIds: string[]; approvedClaims: Claim[]; prohibitedClaims: string[] }): QaResult {
  const flags: QaFlag[] = [];
  const text = `${input.subject}\n${input.body}`;
  const claimsUsed = input.approvedClaims.filter((c) => input.claimIds.includes(c.id));
  // Approved claim text is exempt from pattern checks: an owner has already substantiated it.
  const unapproved = claimsUsed.reduce((t, c) => t.split(c.text).join(" "), text);
  for (const [code, re, severity, message] of RISKY) if (re.test(unapproved)) flags.push({ code, severity, message });
  for (const phrase of input.prohibitedClaims) if (phrase.trim() && text.toLowerCase().includes(phrase.trim().toLowerCase())) flags.push({ code: "PROHIBITED_CLAIM", severity: "block", message: `Contains prohibited wording: "${phrase}".` });
  const unknown = input.claimIds.filter((id) => !input.approvedClaims.some((c) => c.id === id));
  if (unknown.length) flags.push({ code: "UNAPPROVED_CLAIM", severity: "block", message: "References a claim that is not approved for this service." });
  if (!claimsUsed.length) flags.push({ code: "NO_SOURCE", severity: "review", message: "No approved claim is referenced; verify every factual statement." });
  for (const c of claimsUsed) if (!input.body.includes(c.text)) flags.push({ code: "CLAIM_REWORDED", severity: "review", message: `Referenced claim is not quoted exactly: "${c.text.slice(0, 80)}"` });
  for (const m of text.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) if (!(PLACEHOLDERS as readonly string[]).includes(m[1]!)) flags.push({ code: "UNKNOWN_PLACEHOLDER", severity: "block", message: `Unknown placeholder {{${m[1]}}}.` });
  if (/^\s*(re|fwd?):/i.test(input.subject)) flags.push({ code: "DECEPTIVE_SUBJECT", severity: "block", message: "Subject imitates a reply or forward." });
  return { verdict: flags.some((f) => f.severity === "block") ? "reject" : flags.length ? "revise" : "pass", flags };
}
