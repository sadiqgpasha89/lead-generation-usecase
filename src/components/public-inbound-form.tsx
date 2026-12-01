"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/components/client";
import { Badge } from "@/components/ui";

export function PublicInboundFormClient({ slug, questions }: { slug: string; questions: { key: string; label: string; required: boolean }[] }) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const fd = new FormData(e.currentTarget);
    const answers: Record<string, string> = {};
    for (const q of questions) answers[q.key] = String(fd.get(`q_${q.key}`) ?? "");
    try {
      await api(`/api/public/inbound/${encodeURIComponent(slug)}`, {
        fullName: fd.get("fullName"),
        email: fd.get("email"),
        companyName: fd.get("companyName"),
        countryCode: fd.get("countryCode"),
        urgency: fd.get("urgency"),
        timeline: fd.get("timeline"),
        answers,
        consentGiven: fd.get("consentGiven") === "on",
      });
      setDone(true);
    } catch (err) {
      setError((err as { message?: string }).message ?? "Submission failed.");
    } finally {
      setBusy(false);
    }
  }

  if (done) return <p role="status" className="text-sm text-emerald-800">Thank you. Your inquiry has been received and routed to our team.</p>;
  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm font-medium">Full name<input className="input mt-1" name="fullName" required /></label>
      <label className="block text-sm font-medium">Work email<input className="input mt-1" name="email" type="email" required /></label>
      <label className="block text-sm font-medium">Company<input className="input mt-1" name="companyName" required /></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm font-medium">Country code<input className="input mt-1" name="countryCode" defaultValue="IN" maxLength={2} required /></label>
        <label className="block text-sm font-medium">Urgency
          <select className="input mt-1" name="urgency" defaultValue="normal">
            <option value="low">Exploratory</option><option value="normal">Standard</option><option value="high">High</option><option value="urgent">Urgent</option>
          </select>
        </label>
      </div>
      <label className="block text-sm font-medium">Timeline<input className="input mt-1" name="timeline" placeholder="e.g. Q2 2026" /></label>
      {questions.map((q) => (
        <label key={q.key} className="block text-sm font-medium">{q.label}<input className="input mt-1" name={`q_${q.key}`} required={q.required} /></label>
      ))}
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" name="consentGiven" required />
        <span>I consent to {slug} storing and processing this inquiry to respond to my request.</span>
      </label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <button className="btn btn-primary w-full" disabled={busy}>{busy ? "Submitting…" : "Submit inquiry"}</button>
      <p className="text-center text-xs text-slate-500"><Badge>Consent & privacy verified</Badge></p>
    </form>
  );
}
