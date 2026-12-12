"use client";

import { useState } from "react";
import { api } from "./client";

type Step = { providerId: string; displayName: string; simulated: boolean; costPerRecordUsd: number; enabled: boolean };

/** Reorders and toggles waterfall providers. Order is the order providers are tried. */
export function WaterfallEditor({ initial, canEdit, endpoint = "enrichment/waterfall" }: { initial: Step[]; canEdit: boolean; endpoint?: string }) {
  const [steps, setSteps] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const move = (i: number, d: -1 | 1) => setSteps((s) => {
    const n = [...s];
    const j = i + d;
    if (j < 0 || j >= n.length) return s;
    [n[i], n[j]] = [n[j]!, n[i]!];
    return n;
  });
  const toggle = (i: number) => setSteps((s) => s.map((x, k) => (k === i ? { ...x, enabled: !x.enabled } : x)));
  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await api(endpoint, { steps: steps.map((s) => ({ providerId: s.providerId, enabled: s.enabled })) });
      setMsg({ ok: true, text: "Waterfall saved." });
    } catch (e) {
      setMsg({ ok: false, text: (e as { message?: string }).message ?? "Could not save." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <ol aria-label="Providers in the order they are tried" className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.providerId} className="flex flex-wrap items-center gap-3 rounded border border-slate-200 p-3 text-sm">
            <span className="w-6 tabular-nums text-slate-500">{i + 1}.</span>
            <label className="flex flex-1 items-center gap-2">
              <input type="checkbox" checked={s.enabled} disabled={!canEdit} onChange={() => toggle(i)} />
              <span className="font-medium">{s.displayName}</span>
              {s.simulated && <span className="rounded bg-amber-100 px-1.5 text-xs text-amber-900">Fictional demo data</span>}
            </label>
            <span className="text-slate-600">${s.costPerRecordUsd.toFixed(3)} / record</span>
            {canEdit && (
              <span className="flex gap-1">
                <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" aria-label={`Move ${s.displayName} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" aria-label={`Move ${s.displayName} down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>↓</button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {canEdit && <button type="button" className="mt-3 rounded bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save order"}</button>}
      <p role="status" className={`mt-2 text-sm ${msg?.ok ? "text-emerald-700" : "text-red-700"}`}>{msg?.text}</p>
    </div>
  );
}
