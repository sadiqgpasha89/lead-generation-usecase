"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/client";
import { Badge, dateTime, human, Status } from "@/components/ui";
import type { ExperimentVariant, JourneyNode } from "@/db/schema";

type JourneyItem = {
  id: string;
  name: string;
  triggerType: string;
  status: string;
  testMode: boolean;
  campaignId: string | null;
  nodes: JourneyNode[];
  updatedAt: string | Date;
};
type RunItem = {
  id: string;
  journeyId: string;
  status: string;
  testMode: boolean;
  stepLog: { nodeId: string; type: string; outcome: string; at: string }[];
  startedAt: string | Date;
};
type ExperimentItem = {
  experiment: { id: string; name: string; hypothesis: string; primaryKpi: string; status: string; winnerVariant: string | null; variants: ExperimentVariant[] };
  campaignName: string;
};

const DEFAULT_NODES: JourneyNode[] = [
  { id: "n1", type: "trigger", label: "Signal / ICP enrollment", config: {}, nextNodeId: "n2" },
  { id: "n2", type: "condition", label: "Target market check", config: { countryCode: "IN" }, nextNodeId: "n3", branchFalseNodeId: "n5" },
  { id: "n3", type: "human_approval", label: "Approval & policy gate", config: {}, nextNodeId: "n4" },
  { id: "n4", type: "email", label: "Send step 1 (approved content)", config: { step: 1 }, nextNodeId: "n5" },
  { id: "n5", type: "exit", label: "Exit / stop on reply or opt-out", config: {}, nextNodeId: null },
];

export function JourneysStudioClient({
  journeys,
  runs,
  experiments,
  campaigns,
  accounts,
  assets,
  canWrite,
}: {
  journeys: JourneyItem[];
  runs: RunItem[];
  experiments: ExperimentItem[];
  campaigns: [string, string][];
  accounts: [string, string][];
  assets: [string, string][];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState("KAN Signal-to-Outreach Journey");
  const [triggerType, setTriggerType] = useState<"signal" | "form_submission" | "campaign_enrollment" | "reply" | "schedule">("signal");
  const [campaignId, setCampaignId] = useState("");
  const [nodes, setNodes] = useState<JourneyNode[]>(DEFAULT_NODES);
  const [simAccountId, setSimAccountId] = useState(accounts[0]?.[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function createJourney(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      await api("/api/v1/journeys", {
        name,
        triggerType,
        campaignId: campaignId || undefined,
        testMode: true,
        nodes,
      });
      setMsg("Journey created in safe test mode.");
      router.refresh();
    } catch (error) {
      setErr((error as { message?: string }).message ?? "Could not create journey.");
    } finally {
      setBusy(false);
    }
  }

  async function simulate(journeyId: string) {
    if (!simAccountId) return;
    setBusy(true);
    setErr("");
    try {
      const run = await api<{ status: string; stepLog: unknown[] }>(`/api/v1/journeys/${journeyId}/simulate`, { accountId: simAccountId });
      setMsg(`Simulated ${run.stepLog.length} step(s) (${run.status}). No email left the system.`);
      router.refresh();
    } catch (error) {
      setErr((error as { message?: string }).message ?? "Simulation failed.");
    } finally {
      setBusy(false);
    }
  }

  function addNode(type: JourneyNode["type"]) {
    const id = `n${nodes.length + 1}`;
    const exit = nodes.find((n) => n.type === "exit");
    const nextNodes = [...nodes];
    const lastNonExit = nextNodes.filter((n) => n.type !== "exit").at(-1);
    const created: JourneyNode = { id, type, label: `${human(type)} step`, config: {}, nextNodeId: exit?.id ?? null };
    if (lastNonExit) lastNonExit.nextNodeId = id;
    const exitIdx = nextNodes.findIndex((n) => n.type === "exit");
    if (exitIdx >= 0) nextNodes.splice(exitIdx, 0, created);
    else nextNodes.push(created);
    setNodes(nextNodes);
  }

  return (
    <div className="space-y-6">
      {canWrite && (
        <form onSubmit={createJourney} className="card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Structured Journey Builder (Test Mode Safe)</h2>
            <Badge tone="info">Test mode enforced until campaign approval</Badge>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="block text-sm font-medium">
              Journey name
              <input className="input mt-1" required value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="block text-sm font-medium">
              Trigger
              <select className="input mt-1" value={triggerType} onChange={(e) => setTriggerType(e.target.value as typeof triggerType)}>
                <option value="signal">Buying signal</option>
                <option value="campaign_enrollment">Campaign enrollment</option>
                <option value="form_submission">Form submission</option>
                <option value="reply">Inbound reply</option>
                <option value="schedule">Schedule</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              Linked campaign (optional)
              <select className="input mt-1" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                <option value="">None (test mode)</option>
                {campaigns.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">Journey Flow ({nodes.length} nodes)</p>
            <div className="flex flex-wrap items-center gap-2">
              {nodes.map((n, idx) => (
                <div key={n.id} className="flex items-center gap-2">
                  <div className="rounded border border-slate-300 bg-slate-50 px-3 py-2 text-xs">
                    <Badge tone={n.type === "exit" ? "warn" : n.type === "human_approval" ? "good" : "neutral"}>{human(n.type)}</Badge>
                    <p className="mt-1 font-medium">{n.label}</p>
                  </div>
                  {idx < nodes.length - 1 && <span aria-hidden="true" className="text-slate-400">→</span>}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {(["condition", "delay", "ai_personalization", "human_approval", "email", "crm_update", "notification"] as const).map((t) => (
                <button key={t} type="button" className="btn btn-sm" onClick={() => addNode(t)}>+ {human(t)}</button>
              ))}
            </div>
          </div>

          {msg && <p role="status" className="text-sm text-emerald-800">{msg}</p>}
          {err && <p role="alert" className="text-sm text-red-800">{err}</p>}
          <button className="btn btn-primary" disabled={busy}>Save journey</button>
        </form>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Saved Journeys</h2>
            {accounts.length > 0 && (
              <select aria-label="Account for journey test run" className="input w-48" value={simAccountId} onChange={(e) => setSimAccountId(e.target.value)}>
                {accounts.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            )}
          </div>
          {journeys.length ? (
            <ul className="space-y-3 text-sm">
              {journeys.map((j) => (
                <li key={j.id} className="rounded border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">{j.name}</p>
                      <p className="text-xs text-slate-600">Trigger: {human(j.triggerType)} · {j.nodes.length} nodes · {j.testMode ? "Test mode" : "Live"}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Status value={j.status} />
                      {canWrite && simAccountId && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => simulate(j.id)}>Test run</button>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-600">No journeys created yet.</p>}
        </div>

        <div className="card space-y-3">
          <h2 className="text-sm font-semibold">Recent Journey Test Runs</h2>
          {runs.length ? (
            <ul className="space-y-2 text-xs">
              {runs.slice(0, 8).map((r) => (
                <li key={r.id} className="rounded border border-slate-200 p-2">
                  <div className="flex items-center justify-between">
                    <Status value={r.status} />
                    <span className="text-slate-600">{dateTime(r.startedAt)}</span>
                  </div>
                  <p className="mt-1 text-slate-700">{r.stepLog.map((s) => `${s.type}:${s.outcome}`).join(" → ")}</p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-600">Run a test simulation to inspect step-by-step execution.</p>}
        </div>
      </div>

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">A/B Experiments</h2>
          <span className="text-xs text-slate-600">{assets.length} content asset(s) available</span>
        </div>
        {experiments.length ? (
          <ul className="space-y-2 text-sm">
            {experiments.map((e) => (
              <li key={e.experiment.id} className="rounded border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{e.experiment.name} · <span className="text-slate-600">{e.campaignName}</span></p>
                    <p className="text-xs text-slate-600">{e.experiment.hypothesis}</p>
                  </div>
                  <Status value={e.experiment.status} />
                </div>
                <div className="mt-2 flex flex-wrap gap-3 text-xs">
                  {e.experiment.variants.map((v) => (
                    <span key={v.key} className="rounded bg-slate-100 px-2 py-1">
                      Variant {v.key}: {v.splitPercent}% split · {v.sends} sends · {v.positiveReplies} positive
                    </span>
                  ))}
                  {e.experiment.winnerVariant && <Badge tone="good">Winner: {e.experiment.winnerVariant}</Badge>}
                  <span className="w-full text-slate-600">{(e as { caution?: string }).caution}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-600">No A/B experiments configured yet.</p>}
      </div>
    </div>
  );
}
