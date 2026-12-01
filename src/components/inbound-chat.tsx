"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/components/client";
import { Badge } from "@/components/ui";

export function QualificationChatConsole({ services }: { services: [string, string][] }) {
  const [sessionToken, setSessionToken] = useState<string | undefined>(undefined);
  const [serviceOfferingId, setServiceOfferingId] = useState("");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<{ role: string; content: string; citations?: { title: string }[] }[]>([
    { role: "assistant", content: "Hello! I am an AI qualification assistant. Ask about our approved services, or ask to speak with a human specialist at any time." },
  ]);
  const [handedOff, setHandedOff] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!input.trim()) return;
    const text = input.trim();
    setInput("");
    setMessages((m) => [...m, { role: "user", content: text }]);
    setBusy(true);
    try {
      const res = await api<{ sessionToken: string; reply: string; handedOff: boolean; citations: { title: string }[] }>("/api/v1/chat/turn", {
        sessionToken,
        serviceOfferingId: serviceOfferingId || undefined,
        message: text,
      });
      setSessionToken(res.sessionToken);
      setHandedOff(res.handedOff);
      setMessages((m) => [...m, { role: "assistant", content: res.reply, citations: res.citations }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Knowledge-Grounded Qualification Chatbot</h2>
        <div className="flex items-center gap-2">
          <Badge tone="info">AI Assistant (Disclosed)</Badge>
          {handedOff && <Badge tone="warn">Handed off to Inbox</Badge>}
        </div>
      </div>
      <select aria-label="Service context" className="input w-64" value={serviceOfferingId} onChange={(e) => setServiceOfferingId(e.target.value)}>
        <option value="">All approved services</option>
        {services.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <div className="max-h-72 space-y-2 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-3 text-sm">
        {messages.map((m, idx) => (
          <div key={idx} className={`rounded p-2 ${m.role === "user" ? "ml-8 bg-indigo-50" : "mr-8 bg-white border border-slate-200"}`}>
            <p className="text-[11px] font-semibold uppercase text-slate-500">{m.role === "user" ? "Visitor" : "AI Assistant"}</p>
            <p className="whitespace-pre-wrap">{m.content}</p>
            {m.citations && m.citations.length > 0 && (
              <p className="mt-1 text-xs text-slate-500">Sources: {m.citations.map((c) => c.title).join(", ")}</p>
            )}
          </div>
        ))}
      </div>
      <form onSubmit={send} className="flex gap-2">
        <input aria-label="Chat message" className="input flex-1" placeholder="Ask a question or request a specialist…" value={input} onChange={(e) => setInput(e.target.value)} />
        <button className="btn btn-primary" disabled={busy}>{busy ? "Sending…" : "Send"}</button>
      </form>
    </div>
  );
}
