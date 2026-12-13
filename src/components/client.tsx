"use client";

import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

type ApiError = { message: string; details?: string[]; requestId?: string };

export async function api<T = Record<string, unknown>>(path: string, body: unknown = {}): Promise<T> {
  const response = await fetch(path.startsWith("/") ? path : `/api/v1/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const payload = (await response.json().catch(() => null)) as { data?: T; error?: ApiError; message?: string } | null;
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/api/auth")) window.location.assign("/login");
    throw payload?.error ?? { message: payload?.message ?? "The request failed. Please try again." };
  }
  return (payload?.data ?? payload) as T;
}

function ErrorNote({ error }: { error: ApiError | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900">
      <p className="font-medium">{error.message}</p>
      {error.details?.length ? <ul className="ml-5 list-disc">{error.details.map((d) => <li key={d}>{d}</li>)}</ul> : null}
      {error.requestId && <p className="mt-1 text-xs">Request id {error.requestId}</p>}
    </div>
  );
}

/** Native modal dialog: traps focus, closes on Escape and restores focus to the trigger. */
function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" aria-labelledby={id} onClose={onClose}>
      {open && (<div className="max-h-[85vh] overflow-y-auto p-5"><h2 id={id} className="mb-3 text-base font-semibold">{title}</h2>{children}</div>)}
    </dialog>
  );
}

export type ButtonProps = {
  label: string; endpoint: string; body?: Record<string, unknown>; confirm?: string; reason?: boolean | "optional";
  variant?: "primary" | "danger" | "default"; small?: boolean; success?: string; redirectTo?: string;
};

export function ActionButton({ label, endpoint, body = {}, confirm, reason, variant = "default", small, success, redirectTo }: ButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [note, setNote] = useState("");
  const cls = `btn ${variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-danger" : ""} ${small ? "btn-sm" : ""}`;
  const needsDialog = Boolean(confirm || reason);

  async function run(extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      await api(endpoint, { ...body, ...extra });
      setOpen(false);
      if (success) setNote(success);
      if (redirectTo) router.push(redirectTo);
      router.refresh();
    } catch (e) {
      setError(e as ApiError);
      if (!needsDialog) setOpen(true);
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = new FormData(e.currentTarget).get("reason");
    void run(typeof text === "string" && text ? { reason: text } : {});
  };

  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className={cls} disabled={busy} onClick={() => { setError(null); if (needsDialog) setOpen(true); else void run(); }}>{busy ? "Working…" : label}</button>
      <span role="status" className="text-xs text-emerald-800">{note}</span>
      <Modal open={open} onClose={() => setOpen(false)} title={label}>
        <form onSubmit={submit} className="space-y-3">
          {confirm && <p className="text-sm text-slate-700">{confirm}</p>}
          {reason && (<label className="block text-sm font-medium">Reason{reason === "optional" ? " (needed if there are review flags)" : ""}<textarea name="reason" className="input mt-1" rows={2} required={reason === true} minLength={reason === true ? 3 : undefined} /></label>)}
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setOpen(false)}>Close</button>
            {needsDialog && <button type="submit" className={`btn ${variant === "danger" ? "btn-danger" : "btn-primary"}`} disabled={busy}>Confirm</button>}
          </div>
        </form>
      </Modal>
    </span>
  );
}

export type Field = {
  name: string; label: string; help?: string; required?: boolean; value?: string | number | boolean | string[];
  type?: "text" | "email" | "password" | "number" | "textarea" | "select" | "checkbox" | "lines" | "codes" | "multi" | "datetime" | "date" | "url";
  options?: [string, string][];
};

function readForm(form: HTMLFormElement, fields: Field[]): Record<string, unknown> {
  const data = new FormData(form);
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === "checkbox") out[f.name] = data.get(f.name) === "on";
    else if (f.type === "multi") out[f.name] = data.getAll(f.name);
    else {
      const raw = String(data.get(f.name) ?? "").trim();
      if (f.type === "lines") out[f.name] = raw.split("\n").map((s) => s.trim()).filter(Boolean);
      else if (f.type === "codes") out[f.name] = raw.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
      else if (!raw) continue;
      else if (f.type === "datetime") out[f.name] = new Date(raw).toISOString();
      else out[f.name] = raw;
    }
  }
  return nest(out);
}

/** Turns "criteria.industry" style field names into nested objects. */
function nest(flat: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split(".");
    let node = out;
    parts.slice(0, -1).forEach((part, i) => { node = (node[part] ??= /^\d+$/.test(parts[i + 1]!) ? [] : {}) as Record<string, unknown>; });
    node[parts.at(-1)!] = value;
  }
  return out;
}

function FieldInput({ f }: { f: Field }) {
  const id = useId();
  const help = f.help ? `${id}-help` : undefined;
  const common = { id, name: f.name, required: f.required, "aria-describedby": help, className: "input mt-1" };
  const text = Array.isArray(f.value) ? f.value.join(f.type === "codes" ? ", " : "\n") : f.value === undefined ? undefined : String(f.value);
  if (f.type === "checkbox") return <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" name={f.name} defaultChecked={f.value === true} />{f.label}</label>;
  if (f.type === "multi") {
    return (
      <fieldset className="text-sm"><legend className="font-medium">{f.label}</legend>
        <div className="mt-1 flex flex-wrap gap-3">{f.options?.map(([v, l]) => <label key={v} className="flex items-center gap-1.5"><input type="checkbox" name={f.name} value={v} defaultChecked={Array.isArray(f.value) && f.value.includes(v)} />{l}</label>)}</div>
      </fieldset>
    );
  }
  return (
    <div className="text-sm">
      <label htmlFor={id} className="font-medium">{f.label}{f.required ? " *" : ""}</label>
      {f.type === "textarea" || f.type === "lines" ? <textarea {...common} rows={f.type === "lines" ? 4 : 5} defaultValue={text} />
        : f.type === "select" ? <select {...common} defaultValue={text ?? ""}><option value="" disabled={f.required}>Select…</option>{f.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        : <input {...common} type={f.type === "datetime" ? "datetime-local" : f.type === "codes" ? "text" : (f.type ?? "text")} defaultValue={text} step={f.type === "number" ? "any" : undefined} autoComplete={f.type === "password" ? "new-password" : "off"} />}
      {f.help && <p id={help} className="mt-0.5 text-xs text-slate-600">{f.help}</p>}
    </div>
  );
}

export type FormProps = {
  endpoint: string; fields: Field[]; submit?: string; trigger?: string; extra?: Record<string, unknown>;
  redirectTo?: string; /** "/app/x/{id}" is filled from the response */ success?: string; primary?: boolean; resultKey?: string; small?: boolean;
};

export function ApiForm({ endpoint, fields, submit = "Save", trigger, extra, redirectTo, success, primary, resultKey, small }: FormProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [note, setNote] = useState("");
  const [result, setResult] = useState("");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError(null);
    setNote("");
    try {
      const data = await api<Record<string, unknown>>(endpoint, { ...extra, ...readForm(form, fields) });
      if (resultKey) setResult(String(data[resultKey] ?? ""));
      else setOpen(false);
      setNote(success ?? "Saved.");
      if (redirectTo) router.push(redirectTo.replace("{id}", String(data.id ?? data.runId ?? "")));
      router.refresh();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <form onSubmit={onSubmit} className="space-y-3">
      {fields.map((f) => <FieldInput key={f.name} f={f} />)}
      <ErrorNote error={error} />
      {result && (<label className="block text-sm font-medium">Copy this now; it is shown only once<input readOnly className="input mt-1 font-mono text-xs" value={result} onFocus={(e) => e.currentTarget.select()} /></label>)}
      <div className="flex items-center justify-end gap-2">
        <span role="status" className="mr-auto text-sm text-emerald-800">{note}</span>
        {trigger && <button type="button" className="btn" onClick={() => setOpen(false)}>Close</button>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Working…" : submit}</button>
      </div>
    </form>
  );
  if (!trigger) return body;
  return (
    <>
      <button type="button" className={`btn ${primary ? "btn-primary" : ""} ${small ? "btn-sm" : ""}`} onClick={() => { setError(null); setNote(""); setResult(""); setOpen(true); }}>{trigger}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={trigger}>{body}</Modal>
    </>
  );
}

type Report = { total: number; inserted: number; duplicates: number; review: number; rejected: number; errors: { row: number; message: string }[]; committed: boolean };

export function CsvImport() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(commit: boolean) {
    setBusy(true);
    setError(null);
    try {
      setReport(await api<Report>("accounts/import", { csv, commit }));
      if (commit) router.refresh();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="btn" onClick={() => { setReport(null); setError(null); setCsv(""); setOpen(true); }}>Import CSV</button>
      <Modal open={open} onClose={() => setOpen(false)} title="Import accounts from CSV">
        <div className="space-y-3 text-sm">
          <p>Columns: <code>company, domain, country, industry, employee_band, technologies</code> (technologies separated by <code>;</code>). Limit 1 MB and 2,000 rows. Upload only data you are permitted to use.</p>
          <label className="block font-medium">CSV file
            <input type="file" accept=".csv,text/csv" className="input mt-1" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setReport(null); if (f.size > 1_000_000) setError({ message: "File exceeds 1 MB." }); else setCsv(await f.text()); } }} />
          </label>
          <label className="block font-medium">Or paste rows<textarea className="input mt-1 font-mono text-xs" rows={6} value={csv} onChange={(e) => { setCsv(e.target.value); setReport(null); }} /></label>
          {report && (
            <div role="status" className="rounded-md border border-slate-300 bg-slate-50 p-2">
              <p className="font-medium">{report.committed ? "Imported" : "Preview (nothing saved)"}: {report.total} rows</p>
              <p>{report.inserted} new · {report.duplicates} duplicates · {report.review} for review · {report.rejected} rejected</p>
              <ul className="ml-5 list-disc text-red-800">{report.errors.slice(0, 8).map((e) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul>
            </div>
          )}
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setOpen(false)}>Close</button>
            <button type="button" className="btn" disabled={!csv || busy} onClick={() => run(false)}>Preview</button>
            <button type="button" className="btn btn-primary" disabled={!report || report.committed || busy} onClick={() => run(true)}>Import</button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** Refreshes the page while background work is in progress, for a bounded number of polls. */
export function AutoRefresh({ active, seconds = 3 }: { active: boolean; seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let n = 0;
    const timer = setInterval(() => { if (++n > 40) clearInterval(timer); else router.refresh(); }, seconds * 1000);
    return () => clearInterval(timer);
  }, [active, seconds, router]);
  return active ? <p role="status" className="mb-3 text-sm text-indigo-800">Background work in progress. This page updates automatically.</p> : null;
}

/** Sidebar link. `others` lets a parent route (e.g. /app/content) stay inactive while a more specific sibling matches. */
export function NavLink({ href, children, icon, others = [] }: { href: string; children: ReactNode; icon?: ReactNode; others?: string[] }) {
  const path = usePathname();
  const matches = (h: string) => path === h || path.startsWith(`${h}/`);
  const active = matches(href) && !others.some((o) => o.length > href.length && o.startsWith(href) && matches(o));
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`group flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${active ? "bg-white/10 font-medium text-white shadow-[inset_2px_0_0_#818cf8]" : "text-slate-400 hover:bg-white/5 hover:text-slate-100"}`}>
      {icon && <span className={active ? "text-indigo-300" : "text-slate-500 group-hover:text-slate-300"}>{icon}</span>}
      <span className="truncate">{children}</span>
    </Link>
  );
}

export function OrgSwitcher({ current, options }: { current: string; options: { id: string; name: string }[] }) {
  if (options.length < 2) return <span className="truncate text-sm font-semibold text-slate-900">{options[0]?.name}</span>;
  return (
    <select aria-label="Organization" className="input w-auto" value={current} onChange={(e) => { document.cookie = `kan_org=${e.target.value}; Path=/; SameSite=Lax; Max-Age=31536000`; window.location.assign("/app/overview"); }}>
      {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </select>
  );
}

export function SignOut() {
  return <button type="button" className="btn btn-sm btn-ghost" onClick={async () => { await api("/api/auth/sign-out").catch(() => undefined); window.location.assign("/login"); }}>Sign out</button>;
}

/** Mobile navigation drawer. Closes on route change and on Escape so the next page is not hidden behind it. */
export function MobileNav({ children }: { children: ReactNode }) {
  const path = usePathname();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (ref.current) ref.current.open = false; }, [path]);
  return (
    <details ref={ref} className="relative lg:hidden" onKeyDown={(e) => { if (e.key === "Escape" && ref.current) ref.current.open = false; }}>
      <summary className="btn btn-sm cursor-pointer list-none" aria-label="Open navigation menu">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        Menu
      </summary>
      <div className="absolute left-0 z-50 mt-2 max-h-[78vh] w-72 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-3 shadow-2xl">{children}</div>
    </details>
  );
}
