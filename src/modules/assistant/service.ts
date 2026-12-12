import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError, invalid } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { sanitizeUntrustedText } from "@/lib/sanitize";
import { getAccount } from "@/modules/accounts/service";
import { contextAnswerAgent, type answerStatement } from "@/modules/agents/definitions";
import { beginRun, createRun, finishRun, runAgent } from "@/modules/agents/runtime";
import { getCrmContext } from "@/modules/crm/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { getAccountIntent } from "@/modules/intent/service";
import { listAccountSignals } from "@/modules/signals/service";

/**
 * Context assistant. Retrieval is deterministic and permission-checked (the same services the web app and MCP server use);
 * the model only phrases an answer over that evidence. Code then enforces grounding: a statement of fact must cite evidence
 * that was actually supplied, or it is dropped. Personal contact data is never retrieved. Pending, rejected and expired signals are excluded.
 */
export const askInput = z.object({ accountId: z.uuid(), question: z.string().trim().min(3, "Ask a question").max(500) });
export type Statement = z.infer<typeof answerStatement>;
export type Evidence = { id: string; kind: string; source: string; asOf: string | null; text: string; url?: string | null };

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

/** Gathers everything the assistant may use for one account. Exported for tests. */
export async function gatherEvidence(ctx: Ctx, accountId: string): Promise<{ company: string; evidence: Evidence[] }> {
  const [profile, signals, intent, crm] = await Promise.all([
    getAccount(ctx, accountId), listAccountSignals(ctx, accountId, 25), getAccountIntent(ctx, accountId),
    getCrmContext(ctx, accountId).catch(() => null), // an unreachable CRM must not block an answer
  ]);
  const a = profile.account;
  const evidence: Evidence[] = [{
    id: "profile", kind: "profile", source: "Workspace record", asOf: iso(a.lastResearchedAt),
    text: `${a.legalName}: ${[a.industry, a.countryCode, a.employeeBand && `${a.employeeBand} employees`, `status ${a.status}`].filter(Boolean).join(", ")}${a.technologies.length ? `; recorded technologies: ${a.technologies.join(", ")}` : ""}.`,
  }];
  if (profile.latestScore) evidence.push({ id: "score", kind: "score", source: `Fit score ${profile.latestScore.scoreVersion}`, asOf: iso(profile.latestScore.createdAt), text: `Fit score ${profile.latestScore.totalScore} (${profile.latestScore.label}), confidence ${profile.latestScore.confidence}.` });
  for (const f of profile.facts.slice(0, 15)) evidence.push({ id: `fact:${f.factKey}`, kind: "fact", source: `Recorded fact (${f.status})`, asOf: null, text: `${f.factKey}: ${typeof f.value === "string" ? f.value : JSON.stringify(f.value)} (confidence ${f.confidence}).` });
  const now = Date.now();
  for (const s of signals.filter((x) => x.status === "accepted" && (!x.expiresAt || new Date(x.expiresAt).getTime() > now))) {
    const e = s.evidence[0];
    evidence.push({ id: `signal:${s.id}`, kind: "signal", source: e?.sourceName ?? "Signal", asOf: iso(s.eventDate ?? s.detectedAt), url: e?.sourceUrl, text: `${s.title}${s.summary ? `: ${s.summary}` : ""} (${s.type}, confidence ${s.confidence}).` });
  }
  for (const i of intent) evidence.push({ id: `intent:${i.topicId}`, kind: "intent", source: `${i.sourceName} (${i.sourceType})`, asOf: iso(i.observedAt), url: i.sourceUrl, text: `Intent on "${i.topic}": score ${i.score}, trend ${i.trend}.` });
  if (crm && crm.connected && "found" in crm && crm.found) evidence.push({ id: "crm", kind: "crm", source: "HubSpot (live read)", asOf: crm.fetchedAt, text: `HubSpot company: lifecycle stage ${crm.lifecycleStage ?? "not set"}, last contacted ${crm.lastContacted ?? "never recorded"}.` });
  return { company: a.legalName, evidence };
}

/** Deterministic grounding. Facts and inferences must cite supplied evidence; anything that does not is removed. */
export function ground(statements: Statement[], evidence: Evidence[]): { statements: (Statement & { citations: Evidence[] })[]; dropped: number } {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const kept: (Statement & { citations: Evidence[] })[] = [];
  let dropped = 0;
  for (const s of statements) {
    const citations = [...new Set(s.evidenceIds)].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    if (s.status !== "unknown" && citations.length === 0) { dropped++; continue; }
    kept.push({ ...s, evidenceIds: citations.map((c) => c.id), citations });
  }
  if (!kept.length) kept.push({ text: "The recorded evidence does not answer this question.", status: "unknown", evidenceIds: [], citations: [] });
  return { statements: kept, dropped };
}

export async function ask(ctx: Ctx, input: z.infer<typeof askInput>) {
  authorize(ctx, "agent:run");
  const question = sanitizeUntrustedText(input.question, 500).trim();
  if (question.length < 3) throw invalid("Ask a question.");
  await rateLimit(`assistant:${ctx.userId}`, 30, 3600);
  const { company, evidence } = await gatherEvidence(ctx, input.accountId); // also proves the account exists in this organization
  const run = await createRun(ctx.organizationId, { workflowName: "context-assistant", idempotencyKey: `assistant:${randomUUID()}`, initiatedBy: ctx.userId, parentObjectType: "account", parentObjectId: input.accountId, inputSummary: { questionLength: question.length, evidenceCount: evidence.length } });
  await beginRun(ctx.organizationId, run.id);
  try {
    const out = await runAgent(ctx.organizationId, run.id, "answer", contextAnswerAgent, { question, company, evidence: evidence.map(({ id, kind, source, asOf, text }) => ({ id, kind, source, asOf, text })) });
    const grounded = ground(out.statements, evidence);
    await finishRun(ctx.organizationId, run.id, "succeeded", { statements: grounded.statements.length, droppedUngrounded: grounded.dropped });
    return { runId: run.id, company, statements: grounded.statements, droppedUngrounded: grounded.dropped, evidenceCount: evidence.length };
  } catch (error) {
    const code = error instanceof AppError ? error.code : "INTERNAL";
    await finishRun(ctx.organizationId, run.id, "failed", {}, { code, message: error instanceof AppError ? error.message : "The assistant failed." });
    throw error;
  }
}
