"use client";

import { useState, type FormEvent } from "react";
import { api } from "./client";

type Citation = { id: string; kind: string; source: string; asOf: string | null; url?: string | null };
type Statement = { text: string; status: "fact" | "inference" | "unknown"; citations: Citation[] };
type Answer = { statements: Statement[]; droppedUngrounded: number; evidenceCount: number };
const LABEL = { fact: "Evidence", inference: "Inference", unknown: "Not known" } as const;

/** Question box for one account. Every statement shows its label and the evidence it rests on. */
export function AskAssistant({ accountId }: { accountId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const question = String(new FormData(e.currentTarget).get("question") ?? "");
    setBusy(true); setError(""); setAnswer(null);
    try { setAnswer(await api<Answer>("assistant/ask", { accountId, question })); }
    catch (err) { setError((err as { message?: string }).message ?? "The assistant could not answer."); }
    finally { setBusy(false); }
  }
  return (
    <div>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <label className="min-w-64 flex-1 text-sm font-medium">Ask about this account<input className="input mt-1" name="question" required minLength={3} maxLength={500} placeholder="What recent activity suggests interest in analytics?" /></label>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Thinking…" : "Ask"}</button>
      </form>
      <p className="mt-1 text-xs text-slate-600">Answers use only recorded evidence for this account: profile, score, accepted signals, intent and CRM context. No contact details are used.</p>
      {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
      {answer && (
        <div className="mt-3 space-y-2" aria-live="polite">
          <ul className="space-y-2">
            {answer.statements.map((s, i) => (
              <li key={i} className="rounded-md border border-slate-200 p-2 text-sm">
                <span className="mr-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium">{LABEL[s.status]}</span>{s.text}
                {s.citations.length > 0 && <span className="mt-1 block text-xs text-slate-600">Based on: {s.citations.map((c) => `${c.source}${c.asOf ? `, ${c.asOf.slice(0, 10)}` : ""}`).join("; ")}</span>}
              </li>
            ))}
          </ul>
          {answer.droppedUngrounded > 0 && <p className="text-xs text-amber-800">{answer.droppedUngrounded} statement(s) were removed because they cited no recorded evidence.</p>}
        </div>
      )}
    </div>
  );
}
