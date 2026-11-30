import { sleep } from "workflow";
import { dispatchStep } from "./steps";

const MAX_CYCLES = 500;

/**
 * Durable sequence driver. Sleeps until the next message is due, then dispatches through the policy gate.
 * Duplicate runs are harmless because every send is claimed idempotently. Ends when the campaign is no longer active.
 */
export async function outreachSequenceWorkflow(org: string, campaignId: string) {
  "use workflow";
  for (let cycle = 0; cycle < MAX_CYCLES; cycle++) {
    const progress = await dispatchStep(org, campaignId);
    if (progress.finished || !progress.nextDueAt) return progress;
    await sleep(new Date(progress.nextDueAt));
  }
  return null;
}
