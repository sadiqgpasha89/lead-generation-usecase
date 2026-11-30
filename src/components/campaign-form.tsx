"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api } from "./client";

export type CampaignOptions = {
  services: { id: string; name: string }[];
  icps: { versionId: string; name: string; version: number; serviceId: string; markets: string[] }[];
  content: { id: string; title: string; serviceId: string; status: string }[];
  markets: string[];
};
export type CampaignInitial = {
  name: string; objective: string; serviceOfferingId: string; icpVersionId: string; markets: string[]; minScore: number; dailyCap: number;
  sendWindowStartHour: number; sendWindowEndHour: number; businessDaysOnly: boolean; steps: { contentAssetId: string; delayDays: number }[]; personas: string[]; budgetLimit?: number; currency?: string;
};

const blank: CampaignInitial = { name: "", objective: "", serviceOfferingId: "", icpVersionId: "", markets: [], minScore: 60, dailyCap: 20, sendWindowStartHour: 9, sendWindowEndHour: 17, businessDaysOnly: true, steps: [{ contentAssetId: "", delayDays: 0 }], personas: [] };

export function CampaignForm({ options, initial, id }: { options: CampaignOptions; initial?: CampaignInitial; id?: string }) {
  const router = useRouter();
  const [v, setV] = useState<CampaignInitial>(initial ?? blank);
  const [error, setError] = useState<{ message: string; details?: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<CampaignInitial>) => setV((current) => ({ ...current, ...patch }));
  const step = (i: number, patch: Partial<CampaignInitial["steps"][number]>) => set({ steps: v.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const content = options.content.filter((c) => c.serviceId === v.serviceOfferingId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ id: string }>(id ? `campaigns/${id}` : "campaigns", { ...v, budgetLimit: v.budgetLimit || undefined, currency: v.currency || undefined });
      router.push(`/app/campaigns/${result.id}`);
      router.refresh();
    } catch (err) {
      setError(err as { message: string });
      setBusy(false);
    }
  }
  const num = (label: string, key: "minScore" | "dailyCap" | "sendWindowStartHour" | "sendWindowEndHour", min: number, max: number) => (
    <label className="text-sm font-medium">{label}<input type="number" min={min} max={max} required className="input mt-1" value={v[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} /></label>
  );
  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset className="card grid gap-3 md:grid-cols-2"><legend className="px-1 text-sm font-semibold">1. Objective and service</legend>
        <label className="text-sm font-medium">Campaign name<input className="input mt-1" required minLength={3} value={v.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="text-sm font-medium">Service line<select className="input mt-1" required value={v.serviceOfferingId} onChange={(e) => set({ serviceOfferingId: e.target.value, icpVersionId: "", steps: [{ contentAssetId: "", delayDays: 0 }] })}><option value="" disabled>Select an approved service…</option>{options.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="text-sm font-medium md:col-span-2">Objective<textarea className="input mt-1" rows={2} required minLength={10} value={v.objective} onChange={(e) => set({ objective: e.target.value })} /></label>
      </fieldset>
      <fieldset className="card grid gap-3 md:grid-cols-3"><legend className="px-1 text-sm font-semibold">2. Market and audience</legend>
        <label className="text-sm font-medium">ICP version<select className="input mt-1" required value={v.icpVersionId} onChange={(e) => set({ icpVersionId: e.target.value, markets: options.icps.find((i) => i.versionId === e.target.value)?.markets.filter((m) => options.markets.includes(m)) ?? [] })}><option value="" disabled>Select…</option>{options.icps.filter((i) => i.serviceId === v.serviceOfferingId).map((i) => <option key={i.versionId} value={i.versionId}>{i.name} (v{i.version})</option>)}</select></label>
        {num("Minimum score", "minScore", 0, 100)}
        <div className="text-sm"><span className="font-medium">Markets (enabled by policy)</span><div className="mt-2 flex flex-wrap gap-3">{options.markets.map((m) => <label key={m} className="flex items-center gap-1.5"><input type="checkbox" checked={v.markets.includes(m)} onChange={(e) => set({ markets: e.target.checked ? [...v.markets, m] : v.markets.filter((x) => x !== m) })} />{m}</label>)}</div></div>
      </fieldset>
      <fieldset className="card space-y-2"><legend className="px-1 text-sm font-semibold">3. Email sequence and content</legend>
        {v.steps.map((s, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3">
            <label className="min-w-60 flex-1 text-sm font-medium">Step {i + 1} content<select className="input mt-1" required value={s.contentAssetId} onChange={(e) => step(i, { contentAssetId: e.target.value })}><option value="" disabled>Select…</option>{content.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.status})</option>)}</select></label>
            {i > 0 && <label className="text-sm font-medium">Days after previous<input type="number" min={0} max={60} className="input mt-1 w-32" value={s.delayDays} onChange={(e) => step(i, { delayDays: Number(e.target.value) })} /></label>}
            {i > 0 && <button type="button" className="btn" onClick={() => set({ steps: v.steps.filter((_, j) => j !== i) })}>Remove</button>}
          </div>
        ))}
        {v.steps.length < 5 && <button type="button" className="btn btn-sm" onClick={() => set({ steps: [...v.steps, { contentAssetId: "", delayDays: 3 }] })}>Add step</button>}
      </fieldset>
      <fieldset className="card grid gap-3 md:grid-cols-3"><legend className="px-1 text-sm font-semibold">4. Limits and schedule (recipient-safe)</legend>
        {num("Daily send cap", "dailyCap", 1, 500)}
        {num("Window opens (hour)", "sendWindowStartHour", 0, 23)}
        {num("Window closes (hour)", "sendWindowEndHour", 1, 24)}
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={v.businessDaysOnly} onChange={(e) => set({ businessDaysOnly: e.target.checked })} />Business days only</label>
        <label className="text-sm font-medium">Budget limit (optional)<input type="number" min={0} className="input mt-1" value={v.budgetLimit ?? ""} onChange={(e) => set({ budgetLimit: e.target.value ? Number(e.target.value) : undefined })} /></label>
        <label className="text-sm font-medium">Currency<input maxLength={3} className="input mt-1" value={v.currency ?? ""} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} /></label>
      </fieldset>
      {error && <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900"><p className="font-medium">{error.message}</p><ul className="ml-5 list-disc">{error.details?.map((d) => <li key={d}>{d}</li>)}</ul></div>}
      {id && <p className="text-sm text-amber-900">Saving a material change voids any approval and withdraws queued messages.</p>}
      <button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : id ? "Save changes" : "Create draft"}</button>
    </form>
  );
}
