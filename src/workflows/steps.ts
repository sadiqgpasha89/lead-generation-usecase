import { FatalError } from "workflow";
import { AppError } from "@/lib/errors";
import * as research from "@/modules/accounts/research";
import { beginRun, finishRun } from "@/modules/agents/runtime";
import { performDiscoveryRun } from "@/modules/discovery/service";
import { generateDraft, type GenerateInput } from "@/modules/content/service";
import { processCampaign } from "@/modules/outreach/service";
import { classifyReply } from "@/modules/replies/service";
import { createHandoff } from "@/modules/sales/handoff";

/** Policy, validation and permission failures are permanent; only provider failures are retried by the runtime. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AppError && error.code !== "PROVIDER_UNAVAILABLE") throw new FatalError(`${error.code}: ${error.message}`);
    throw error;
  }
}

export async function beginStep(org: string, runId: string) {
  "use step";
  return guard(() => beginRun(org, runId));
}
export async function finishStep(org: string, runId: string, output: Record<string, unknown>) {
  "use step";
  await guard(() => finishRun(org, runId, "succeeded", output));
}
export async function failStep(org: string, runId: string, message: string) {
  "use step";
  const [code, ...rest] = message.split(": ");
  const known = /^[A-Z_]+$/.test(code ?? "");
  await finishRun(org, runId, "failed", {}, { code: known ? code! : "UNKNOWN", message: known ? rest.join(": ").slice(0, 300) : "The run failed. See logs for the correlation id." });
}
export async function discoverStep(org: string, icpVersionId: string) {
  "use step";
  return guard(() => research.discoverAccounts(org, icpVersionId));
}
export async function evidenceStep(org: string, accountId: string) {
  "use step";
  return guard(() => research.collectEvidence(org, accountId));
}
export async function synthesizeStep(org: string, accountId: string, runId: string) {
  "use step";
  return guard(() => research.synthesizeAccount(org, accountId, runId));
}
export async function contactsStep(org: string, accountId: string) {
  "use step";
  return guard(() => research.enrichContacts(org, accountId));
}
export async function signalsStep(org: string, accountId: string, runId: string) {
  "use step";
  return guard(() => research.detectSignals(org, accountId, runId));
}
export async function scoreStep(org: string, accountId: string) {
  "use step";
  return guard(() => research.rescore(org, accountId));
}
export async function draftStep(org: string, userId: string, runId: string, input: GenerateInput) {
  "use step";
  return guard(() => generateDraft(org, userId, runId, input));
}
export async function classifyStep(org: string, replyId: string, runId: string) {
  "use step";
  return guard(() => classifyReply(org, replyId, runId));
}
export async function dispatchStep(org: string, campaignId: string) {
  "use step";
  return guard(() => processCampaign(org, campaignId));
}
export async function handoffStep(org: string, replyId: string, runId: string) {
  "use step";
  return guard(() => createHandoff(org, replyId, runId));
}
export async function discoveryRunStep(org: string, discoveryRunId: string, autoImport: boolean, userId: string | null) {
  "use step";
  return guard(() => performDiscoveryRun(org, discoveryRunId, autoImport, userId));
}
