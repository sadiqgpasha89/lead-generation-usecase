"use client";

import { useState, type FormEvent } from "react";
import { apiGet } from "@/components/client";
import { Badge, Status } from "@/components/ui";

type SearchHit = {
  chunkId: string;
  assetId: string;
  title: string;
  assetType: string;
  serviceName: string | null;
  version: number;
  status: string;
  sourceUrl: string | null;
  content: string;
  score: number;
};

export function KnowledgeSearchBox({ services }: { services: [string, string][] }) {
  const [query, setQuery] = useState("");
  const [serviceOfferingId, setServiceOfferingId] = useState("");
  const [approvedOnly, setApprovedOnly] = useState(true);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setError("");
    try {
      const qs = new URLSearchParams({ query: query.trim(), approvedOnly: String(approvedOnly) });
      if (serviceOfferingId) qs.set("serviceOfferingId", serviceOfferingId);
      const data = await apiGet<SearchHit[]>(`/api/v1/knowledge/search?${qs.toString()}`);
      setHits(data);
    } catch (err) {
      setError((err as { message?: string }).message ?? "Search failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3">
      <h2 className="text-sm font-semibold">Knowledge Retrieval & Citation Search (Hybrid RAG)</h2>
      <form onSubmit={search} className="flex flex-wrap items-center gap-2">
        <input aria-label="Search knowledge base" className="input min-w-60 flex-1" placeholder="Search capabilities, case studies, FAQs, objection handling…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Filter by service" className="input w-48" value={serviceOfferingId} onChange={(e) => setServiceOfferingId(e.target.value)}>
          <option value="">All services</option>
          {services.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={approvedOnly} onChange={(e) => setApprovedOnly(e.target.checked)} />
          Approved only
        </label>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Searching…" : "Search KB"}</button>
      </form>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      {hits !== null && (
        hits.length ? (
          <ul className="space-y-2 text-sm">
            {hits.map((h) => (
              <li key={h.chunkId} className="rounded border border-slate-200 bg-slate-50 p-3">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <strong>{h.title}</strong>
                  <Badge>{h.assetType.replace("_", " ")}</Badge>
                  {h.serviceName && <Badge tone="info">{h.serviceName}</Badge>}
                  <Status value={h.status} />
                  <span className="ml-auto text-xs text-slate-500">v{h.version} · score {h.score}</span>
                </div>
                <p className="text-slate-800">{h.content}</p>
                {h.sourceUrl && <p className="mt-1 text-xs"><a className="link" href={h.sourceUrl} target="_blank" rel="noreferrer">Source reference</a></p>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-600">No matching knowledge chunks found.</p>
      )}
    </div>
  );
}
