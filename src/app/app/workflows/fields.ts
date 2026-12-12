import type { Field } from "@/components/client";
import { accountStatusEnum, type WorkflowTrigger } from "@/db/schema";

type Opts = { audiences: [string, string][]; users: [string, string][]; topics: [string, string][]; signalTypes: readonly string[] };

/** Form fields for a workflow definition: shared conditions, trigger-specific conditions, and up to two actions. */
export function definitionFields(trigger: WorkflowTrigger, o: Opts): Field[] {
  const conditions: Field[] = [
    { name: "definition.conditions.minFitScore", label: "Minimum fit score (0–100)", type: "number" },
    { name: "definition.conditions.countries", label: "Countries (codes, comma separated)", type: "codes" },
    { name: "definition.conditions.industries", label: "Industries (comma separated)", type: "codes" },
  ];
  const specific: Field[] = trigger === "signal_accepted"
    ? [{ name: "definition.conditions.signalTypes", label: "Signal types", type: "multi", options: o.signalTypes.map((s) => [s, s.replaceAll("_", " ")]) }, { name: "definition.conditions.minSignalConfidence", label: "Minimum signal confidence (0–1)", type: "number" }]
    : trigger === "intent_trend"
      ? [{ name: "definition.conditions.intentTopicIds", label: "Topics", type: "multi", options: o.topics }, { name: "definition.conditions.minIntentScore", label: "Minimum intent score (0–100)", type: "number" }, { name: "definition.conditions.trends", label: "Trends", type: "multi", options: [["new", "New"], ["rising", "Rising"]] }]
      : trigger === "account_status_changed"
        ? [{ name: "definition.conditions.toStatuses", label: "Account moved to", type: "multi", options: accountStatusEnum.enumValues.map((v) => [v, v.replaceAll("_", " ")]) }]
        : [];
  const action = (i: number): Field[] => [
    { name: `definition.actions.${i}.type`, label: `Action ${i + 1}`, type: "select", required: i === 0, options: [["create_task", "Create a task"], ["add_to_audience", "Add to a static audience"], ["assign_owner", "Assign owner (only if none)"], ["change_status", "Change account status (needs approval)"], ["sync_to_crm", "Send score and top signal to HubSpot (needs approval)"], ...(trigger === "contact_coverage_gap" ? [] : [["enrich_contacts", "Enrich contacts"] as [string, string]])] },
    { name: `definition.actions.${i}.title`, label: `Action ${i + 1}: task title`, help: "Used by “Create a task”." },
    { name: `definition.actions.${i}.assignTo`, label: `Action ${i + 1}: task assignee`, type: "select", options: [["account_owner", "Account owner"], ["unassigned", "Unassigned"]] },
    { name: `definition.actions.${i}.audienceId`, label: `Action ${i + 1}: audience`, type: "select", options: o.audiences },
    { name: `definition.actions.${i}.toStatus`, label: `Action ${i + 1}: new status`, type: "select", options: [["prospect", "Prospect"], ["former_customer", "Former customer"], ["excluded", "Excluded"], ["archived", "Archived"]] },
    { name: `definition.actions.${i}.userId`, label: `Action ${i + 1}: owner`, type: "select", options: o.users },
  ];
  return [...conditions, ...specific, ...action(0), ...action(1)];
}
