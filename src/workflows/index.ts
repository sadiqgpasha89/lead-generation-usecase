import type { GenerateInput } from "@/modules/content/service";
import {
  beginStep, classifyStep, contactsStep, discoverStep, discoveryRunStep, draftStep, evidenceStep, failStep, finishStep, handoffStep, scoreStep, signalsStep, synthesizeStep,
} from "./steps";

/* Workflow definitions are orchestration only; all effects live in idempotent steps. Business state is in PostgreSQL. */

export async function researchAccountWorkflow(org: string, runId: string, accountId: string) {
  "use workflow";
  if (!(await beginStep(org, runId))) return;
  try {
    const evidence = await evidenceStep(org, accountId);
    const synthesis = await synthesizeStep(org, accountId, runId);
    const contacts = await contactsStep(org, accountId);
    const signals = await signalsStep(org, accountId, runId);
    const score = await scoreStep(org, accountId);
    await finishStep(org, runId, { ...evidence, facts: synthesis.facts, unknowns: synthesis.unknowns, ...contacts, signalsCreated: signals.created, ...score });
  } catch (error) {
    await failStep(org, runId, error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  }
}

export async function discoverAccountsWorkflow(org: string, runId: string, icpVersionId: string) {
  "use workflow";
  if (!(await beginStep(org, runId))) return;
  try {
    const result = await discoverStep(org, icpVersionId);
    await finishStep(org, runId, { found: result.found, inserted: result.inserted, duplicates: result.duplicates, review: result.review });
  } catch (error) {
    await failStep(org, runId, error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  }
}

export async function generateContentWorkflow(org: string, runId: string, userId: string, input: GenerateInput) {
  "use workflow";
  if (!(await beginStep(org, runId))) return;
  try {
    const result = await draftStep(org, userId, runId, input);
    await finishStep(org, runId, result);
  } catch (error) {
    await failStep(org, runId, error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  }
}

export async function classifyReplyWorkflow(org: string, runId: string, replyId: string) {
  "use workflow";
  if (!(await beginStep(org, runId))) return;
  try {
    const result = await classifyStep(org, replyId, runId);
    await finishStep(org, runId, result);
  } catch (error) {
    await failStep(org, runId, error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  }
}

export async function salesHandoffWorkflow(org: string, runId: string, replyId: string) {
  "use workflow";
  if (!(await beginStep(org, runId))) return;
  try {
    const result = await handoffStep(org, replyId, runId);
    await finishStep(org, runId, result);
  } catch (error) {
    await failStep(org, runId, error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  }
}

export async function discoveryRunWorkflow(org: string, runId: string, discoveryRunId: string, autoImport: boolean, userId: string | null) {
  "use workflow";
  if (!(await beginStep(org, runId))) return;
  try {
    await discoveryRunStep(org, discoveryRunId, autoImport, userId);
    await finishStep(org, runId, { discoveryRunId });
  } catch (error) {
    await failStep(org, runId, error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  }
}
