"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { api, apiGet } from "@/components/client";
import { Badge, dateTime, human, percent, Status } from "@/components/ui";
import type { DiscoveredAccountItem, DiscoveryCriteria } from "@/db/schema";

type SavedSearch = { id: string; name: string; naturalLanguagePrompt: string | null; criteria: DiscoveryCriteria; lastRunAt: string | Date | null };
type RunSummary = {
  id: string;
  status: string;
  providersUsed: string[];
  providerErrors: { provider: string; error: string }[];
  estimatedCostUsd: number;
  totalFound: number;
  insertedCount: number;
  duplicateCount: number;
  reviewCount: number;
  results: DiscoveredAccountItem[];
  createdAt: string | Date;
};
type Preview = {
  providers: { id: string; displayName: string; simulated: boolean; costPerRecordUsd: number; rateLimitPerMin: number }[];
  maxRecords: number;
  estimatedMaxCostUsd: number;
  ready: boolean;
};

const EMPTY_CRITERIA: DiscoveryCriteria = {
  markets: ["IN", "AE"],
  industries: [],
  employeeBands: [],
  technologies: [],
  signalCategories: [],
  keywords: [],
  excludeDomains: [],
  excludeExisting: true,
  limit: 20,
};

const splitCsv = (v: string): string[] => v.split(",").map((s) => s.trim()).filter(Boolean);

export function DiscoveryHubClient({
  initialSearches,
  initialRuns,
  initialPreview,
  canRun,
  canWrite,
}: {
  initialSearches: SavedSearch[];
  initialRuns: RunSummary[];
  initialPreview: Preview;
  canRun: boolean;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [criteria, setCriteria] = useState<DiscoveryCriteria>(EMPTY_CRITERIA);
  const [searchName, setSearchName] = useState("");
  const [activeRun, setActiveRun] = useState<RunSummary | null>(initialRuns[0] ?? null);
  const [selectedRefs, setSelectedRefs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function translatePrompt() {
    if (!prompt.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const parsed = await api<DiscoveryCriteria>("/api/v1/discovery/translate", { prompt });
      setCriteria(parsed);
      setNotice("Translated criteria below. Review and edit filters before running.");
    } catch (e) {
      setError((e as { message?: string }).message ?? "Could not translate query.");
    } finally {
      setBusy(false);
    }
  }

  async function runSearch(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      // The server queues a durable workflow and returns at once; poll its progress.
      let run = await api<RunSummary>("/api/v1/discovery/runs", { criteria, autoImport: false });
      setActiveRun(run);
      for (let i = 0; i < 60 && ["queued", "running"].includes(run.status); i++) {
        await new Promise((r) => setTimeout(r, 1500));
        run = await apiGet<RunSummary>(`/api/v1/discovery/runs/${run.id}`);
        setActiveRun(run);
      }
      if (["queued", "running"].includes(run.status)) {
        setNotice("Discovery is still running in the background. Reload this page to see the result.");
      } else {
        setSelectedRefs(run.results.filter((r) => r.duplicateStatus === "new" && !r.importedAccountId).map((r) => r.ref));
        setNotice(`Discovery ${run.status}: ${run.totalFound} match(es) found.`);
      }
      router.refresh();
    } catch (err) {
      setError((err as { message?: string }).message ?? "Discovery failed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveSearch() {
    if (!searchName.trim()) {
      setError("Enter a name to save this search.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/discovery/searches", { name: searchName.trim(), naturalLanguagePrompt: prompt || undefined, criteria });
      setSearchName("");
      setNotice("Search saved.");
      router.refresh();
    } catch (err) {
      setError((err as { message?: string }).message ?? "Could not save search.");
    } finally {
      setBusy(false);
    }
  }

  async function importSelected() {
    if (!activeRun || !selectedRefs.length) return;
    setBusy(true);
    setError("");
    try {
      const res = await api<{ inserted: number; duplicates: number; review: number }>(`/api/v1/discovery/runs/${activeRun.id}/import`, { refs: selectedRefs });
      const refreshed = await apiGet<RunSummary>(`/api/v1/discovery/runs/${activeRun.id}`);
      setActiveRun(refreshed);
      setSelectedRefs([]);
      setNotice(`Imported ${res.inserted} new account(s), ${res.duplicates} duplicate(s), ${res.review} queued for duplicate review.`);
      router.refresh();
    } catch (err) {
      setError((err as { message?: string }).message ?? "Import failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Search builder</h2>
          <div className="flex flex-wrap gap-2">
            {initialPreview.providers.map((p) => (
              <Badge key={p.id} tone={p.simulated ? "warn" : "good"}>
                {p.displayName} ({p.simulated ? "Demo / Simulated" : "Live"}) · ~${(p.costPerRecordUsd * criteria.limit).toFixed(2)} max
              </Badge>
            ))}
            {!initialPreview.ready && <Badge tone="bad">No provider configured</Badge>}
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            aria-label="Natural language search criteria"
            className="input flex-1"
            placeholder="Describe target accounts, e.g. Logistics and insurance companies in India or UAE using Power BI or Snowflake"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button type="button" className="btn" disabled={busy || !prompt.trim()} onClick={translatePrompt}>Translate to filters</button>
        </div>

        <form onSubmit={runSearch} className="grid gap-3 md:grid-cols-3">
          <label className="block text-sm font-medium">
            Markets (comma-separated ISO codes)
            <input className="input mt-1" value={criteria.markets.join(", ")} onChange={(e) => setCriteria({ ...criteria, markets: splitCsv(e.target.value.toUpperCase()) })} />
          </label>
          <label className="block text-sm font-medium">
            Industries
            <input className="input mt-1" placeholder="Logistics, Insurance, Retail" value={criteria.industries.join(", ")} onChange={(e) => setCriteria({ ...criteria, industries: splitCsv(e.target.value) })} />
          </label>
          <label className="block text-sm font-medium">
            Employee bands
            <input className="input mt-1" placeholder="501-1000, 1001-5000" value={criteria.employeeBands.join(", ")} onChange={(e) => setCriteria({ ...criteria, employeeBands: splitCsv(e.target.value) })} />
          </label>
          <label className="block text-sm font-medium">
            Technologies
            <input className="input mt-1" placeholder="Power BI, Snowflake, Azure" value={criteria.technologies.join(", ")} onChange={(e) => setCriteria({ ...criteria, technologies: splitCsv(e.target.value) })} />
          </label>
          <label className="block text-sm font-medium">
            Keywords
            <input className="input mt-1" value={criteria.keywords.join(", ")} onChange={(e) => setCriteria({ ...criteria, keywords: splitCsv(e.target.value) })} />
          </label>
          <label className="block text-sm font-medium">
            Result limit (max 50)
            <input className="input mt-1" type="number" min={1} max={50} value={criteria.limit} onChange={(e) => setCriteria({ ...criteria, limit: Number(e.target.value) || 20 })} />
          </label>
          <div className="flex flex-wrap items-center gap-4 md:col-span-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={criteria.excludeExisting} onChange={(e) => setCriteria({ ...criteria, excludeExisting: e.target.checked })} />
              Exclude accounts already in workspace
            </label>
            {canRun && <button className="btn btn-primary" disabled={busy || !initialPreview.ready}>{busy ? "Running…" : "Run discovery"}</button>}
            {canWrite && (
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <input aria-label="Save search name" className="input w-48" placeholder="Search name…" value={searchName} onChange={(e) => setSearchName(e.target.value)} />
                <button type="button" className="btn" disabled={busy} onClick={saveSearch}>Save search</button>
              </div>
            )}
          </div>
        </form>

        {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      </div>

      {activeRun && (
        <div className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold">Discovery Results</h2>
              <Status value={activeRun.status} />
              <span className="text-xs text-slate-600">{activeRun.totalFound} found · {activeRun.insertedCount} imported</span>
            </div>
            {canWrite && selectedRefs.length > 0 && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={importSelected}>
                Import {selectedRefs.length} selected
              </button>
            )}
          </div>
          {activeRun.providerErrors.length > 0 && (
            <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
              Partial provider failures: {activeRun.providerErrors.map((pe) => `${pe.provider}: ${pe.error}`).join("; ")}
            </div>
          )}
          {activeRun.results.length ? (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Select</th><th>Company</th><th>Market / Industry</th><th>Technologies</th><th>Source & Date</th><th>Confidence</th><th>Missing fields</th><th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {activeRun.results.map((r) => (
                    <tr key={r.ref}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${r.legalName}`}
                          disabled={Boolean(r.importedAccountId)}
                          checked={selectedRefs.includes(r.ref)}
                          onChange={(e) => setSelectedRefs((prev) => e.target.checked ? [...prev, r.ref] : prev.filter((x) => x !== r.ref))}
                        />
                      </td>
                      <td>
                        <p className="font-medium">{r.legalName}</p>
                        <p className="text-xs text-slate-600">{r.domain}</p>
                      </td>
                      <td>{[r.countryCode || "Market unknown", r.industry || "Industry unknown"].join(" · ")}{r.employeeBand ? ` (${r.employeeBand} staff)` : ""}</td>
                      <td className="text-xs">{r.technologies.join(", ") || "—"}</td>
                      <td className="text-xs">{r.provider}<br />{dateTime(r.retrievedAt)}</td>
                      <td>{percent(r.confidence)}</td>
                      <td className="text-xs text-slate-600">{r.missingFields.join(", ") || "None"}</td>
                      <td>
                        {r.importedAccountId ? <a className="link text-xs" href={`/app/accounts/${r.importedAccountId}`}>Imported</a> : <Badge tone={r.duplicateStatus === "new" ? "good" : "warn"}>{human(r.duplicateStatus)}</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-slate-600">No new matching companies found for these criteria.</p>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card space-y-2">
          <h2 className="text-sm font-semibold">Saved Searches</h2>
          {initialSearches.length ? (
            <ul className="space-y-2 text-sm">
              {initialSearches.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2 last:border-0">
                  <div>
                    <p className="font-medium">{s.name}</p>
                    <p className="text-xs text-slate-600">Markets: {s.criteria.markets.join(", ") || "Any"} · Industries: {s.criteria.industries.join(", ") || "Any"}</p>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => { setCriteria(s.criteria); if (s.naturalLanguagePrompt) setPrompt(s.naturalLanguagePrompt); setNotice(`Loaded saved search "${s.name}".`); }}>Load</button>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-600">No saved searches yet.</p>}
        </div>

        <div className="card space-y-2">
          <h2 className="text-sm font-semibold">Discovery Run History</h2>
          {initialRuns.length ? (
            <ul className="space-y-2 text-sm">
              {initialRuns.slice(0, 10).map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2 last:border-0">
                  <div>
                    <p className="font-medium">{dateTime(r.createdAt)} · {r.totalFound} found</p>
                    <p className="text-xs text-slate-600">Providers: {r.providersUsed.join(", ")} · Imported: {r.insertedCount}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Status value={r.status} />
                    <button type="button" className="btn btn-sm" onClick={() => setActiveRun(r)}>Inspect</button>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-600">No discovery runs yet.</p>}
        </div>
      </div>
    </div>
  );
}
