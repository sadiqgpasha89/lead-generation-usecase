import Link from "next/link";
import type { ReactNode } from "react";

export const human = (s: string): string => s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
export const date = (d: Date | string | null | undefined, tz = "Asia/Kolkata"): string =>
  d ? new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: tz }).format(new Date(d)) : "—";
export const dateTime = (d: Date | string | null | undefined, tz = "Asia/Kolkata"): string =>
  d ? `${new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(new Date(d))}` : "—";
export const percent = (n: number | null | undefined): string => (n === null || n === undefined ? "—" : `${Math.round(n * 100)}%`);

export function PageHeader({ title, description, crumbs, children }: { title: string; description?: ReactNode; crumbs?: [string, string][]; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {crumbs && (
          <nav aria-label="Breadcrumb" className="mb-1.5 text-xs font-medium text-slate-500">
            {crumbs.map(([label, href]) => (<span key={href}><Link className="hover:text-indigo-700 hover:underline" href={href}>{label}</Link> <span aria-hidden="true" className="mx-1 text-slate-300">/</span> </span>))}
          </nav>
        )}
        <h1 className="text-2xl font-semibold tracking-tight text-slate-950">{title}</h1>
        {description && <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-slate-600">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </header>
  );
}

export function Card({ title, actions, children, className = "" }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">{title}</h2>}
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

const TONES = { neutral: "bg-slate-100 text-slate-800 border-slate-300", good: "bg-emerald-50 text-emerald-800 border-emerald-300", warn: "bg-amber-50 text-amber-900 border-amber-300", bad: "bg-red-50 text-red-800 border-red-300", info: "bg-indigo-50 text-indigo-800 border-indigo-300" };
export type Tone = keyof typeof TONES;
export const Badge = ({ children, tone = "neutral", title }: { children: ReactNode; tone?: Tone; title?: string }) => (
  <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium leading-5 ${TONES[tone]}`}>{children}</span>
);

const STATUS_TONE: Record<string, Tone> = {
  active: "good", approved: "good", accepted: "good", succeeded: "good", delivered: "good", verified: "good", included: "good", connected: "good", pass: "good", won: "good", replied: "good",
  pending: "warn", pending_review: "warn", in_review: "warn", paused: "warn", deferred: "warn", provider_reported: "info", revise: "warn", partial: "warn", delivery_unknown: "warn", draft: "neutral", review: "warn",
  rejected: "bad", failed: "bad", cancelled: "neutral", stale: "bad", bounced: "bad", suppressed: "bad", complained: "bad", unsubscribed: "bad", invalid: "bad", disputed: "bad", reject: "bad", lost: "bad", excluded: "bad", block: "bad", blocked: "bad", competitor: "bad",
  sent: "info", queued: "info", running: "info", sending: "info", verified_sender: "good", inferred: "warn", unverified: "warn", expired: "neutral", unknown: "neutral",
};
/** Status is always conveyed in text; colour is supplementary. */
export const Status = ({ value }: { value: string }) => <Badge tone={STATUS_TONE[value] ?? "neutral"}>{human(value)}</Badge>;

export function Score({ score, label }: { score: number | null; label?: string | null }) {
  if (score === null) return <Badge>Not scored</Badge>;
  const tone: Tone = label === "Excluded" ? "bad" : score >= 80 ? "good" : score >= 60 ? "info" : score >= 40 ? "warn" : "neutral";
  return <Badge tone={tone} title={label ?? undefined}>{score}{label ? ` · ${label}` : ""}</Badge>;
}

const ageInDays = (at: Date): number => Math.floor((new Date().getTime() - at.getTime()) / 86_400_000);

export function Freshness({ at }: { at: Date | null }) {
  if (!at) return <Badge>Never checked</Badge>;
  const days = ageInDays(at);
  return <Badge tone={days > 90 ? "bad" : days > 30 ? "warn" : "neutral"}>{days <= 0 ? "Today" : `${days} d ago`}</Badge>;
}

export const Empty = ({ title = "No data yet", children }: { title?: string; children?: ReactNode }) => (
  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center">
    <span aria-hidden="true" className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-full bg-white text-slate-400 shadow-card ring-1 ring-slate-200">
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M3 13h5l1.5 3h5L16 13h5" /><path d="M5 5h14l2 8v6H3v-6z" /></svg>
    </span>
    <p className="font-medium text-slate-800">{title}</p>
    {children && <div className="mt-1 text-sm text-slate-600">{children}</div>}
  </div>
);

export function Table({ head, rows, empty, caption }: { head: string[]; rows: ReactNode[][]; empty?: ReactNode; caption: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className="table">
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export const Metric = ({ label, value, hint, href }: { label: string; value: ReactNode; hint?: string; href?: string }) => (
  <div className="card relative overflow-hidden transition-shadow hover:shadow-lift">
    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-indigo-500 via-sky-500 to-transparent opacity-70" />
    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{href ? <Link className="hover:text-indigo-700 hover:underline" href={href}>{label}</Link> : label}</p>
    <p className="mt-2 text-3xl font-semibold tracking-tight text-slate-950 tabular-nums">{value}</p>
    {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
  </div>
);

export function Bars({ items, caption }: { items: [string, number][]; caption: string }) {
  const max = Math.max(1, ...items.map(([, v]) => v));
  if (!items.length) return <Empty />;
  return (
    <ul aria-label={caption} className="space-y-2">
      {items.map(([label, value]) => (
        <li key={label} className="grid grid-cols-[minmax(7rem,11rem)_1fr_3rem] items-center gap-2 text-sm">
          <span className="truncate">{human(label)}</span>
          <span className="h-2.5 rounded-full bg-slate-100" aria-hidden="true"><span className="block h-2.5 rounded-full bg-gradient-to-r from-indigo-600 to-sky-500" style={{ width: `${Math.max(value > 0 ? 2 : 0, (value / max) * 100)}%` }} /></span>
          <span className="text-right tabular-nums">{value}</span>
        </li>
      ))}
    </ul>
  );
}

export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
    {items.map(([k, v]) => (<div key={k} className="contents"><dt className="text-slate-600">{k}</dt><dd>{v ?? "Unknown"}</dd></div>))}
  </dl>
);

export function SourceLink({ url, name }: { url: string | null; name: string }) {
  if (!url) return <span>{name}</span>;
  // Reserved example domains belong to fictional demo data and do not resolve.
  if (/\.example(\/|$)/.test(url)) return <span title={url}>{name} <span className="text-xs text-slate-500">(fictional source)</span></span>;
  return /^https?:\/\//.test(url) ? <a className="link" href={url} target="_blank" rel="noopener noreferrer">{name}</a> : <span>{name}</span>;
}

export const Pager = ({ base, params, page, hasMore }: { base: string; params: Record<string, string>; page: number; hasMore: boolean }) => (
  <nav aria-label="Pagination" className="mt-3 flex justify-end gap-2">
    {page > 1 && <Link className="btn btn-sm" href={`${base}?${new URLSearchParams({ ...params, page: String(page - 1) })}`}>Previous</Link>}
    {hasMore && <Link className="btn btn-sm" href={`${base}?${new URLSearchParams({ ...params, page: String(page + 1) })}`}>Next</Link>}
  </nav>
);

export function Filters({ action, children }: { action: string; children: ReactNode }) {
  return (
    <form action={action} method="get" className="card mb-5 flex flex-wrap items-end gap-3 !p-4" aria-label="Filters">
      {children}
      <button className="btn btn-primary" type="submit">Apply</button>
      <Link className="btn" href={action}>Clear</Link>
    </form>
  );
}

export function Select({ name, label, value, options, any = "Any" }: { name: string; label: string; value?: string; options: [string, string][]; any?: string | null }) {
  return (
    <label className="text-xs font-semibold text-slate-700">{label}
      <select name={name} defaultValue={value ?? ""} className="input mt-1 min-w-36">
        {any !== null && <option value="">{any}</option>}
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}
export function TextFilter({ name, label, value, type = "text" }: { name: string; label: string; value?: string; type?: string }) {
  return (
    <label className="text-xs font-semibold text-slate-700">{label}
      <input name={name} type={type} defaultValue={value ?? ""} className="input mt-1" />
    </label>
  );
}
