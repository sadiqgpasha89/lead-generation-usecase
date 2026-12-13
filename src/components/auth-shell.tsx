import Link from "next/link";
import type { ReactNode } from "react";
import { Icon, LogoMark } from "./icons";

const POINTS = [
  "Scores you can explain, calculated by versioned code",
  "Every company fact linked to its source",
  "Nothing is sent until a person approves it",
];

/** Two-panel layout shared by sign-in, password and invitation pages. Reads no configuration. */
export function AuthShell({ title, description, children, footer }: { title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[1fr_1.1fr]">
      <aside className="relative isolate hidden overflow-hidden bg-slate-950 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[radial-gradient(40rem_30rem_at_0%_0%,rgba(99,102,241,0.4),transparent),radial-gradient(30rem_25rem_at_100%_100%,rgba(14,165,233,0.3),transparent)]" />
        <Link href="/" className="flex items-center gap-2.5"><LogoMark /><span className="font-semibold tracking-tight">KAN Growth Engine</span></Link>
        <div>
          <h2 className="max-w-md text-3xl font-semibold leading-tight tracking-tight">Pipeline you can explain, outreach you can trust.</h2>
          <ul className="mt-8 space-y-3 text-sm text-slate-300">
            {POINTS.map((p) => <li key={p} className="flex items-center gap-3"><span className="text-emerald-400"><Icon name="check" /></span>{p}</li>)}
          </ul>
        </div>
        <p className="text-xs text-slate-500">Evidence-backed B2B account intelligence and supervised outreach.</p>
      </aside>
      <main className="flex min-h-screen flex-col items-center justify-center bg-white px-4 py-12 sm:px-8">
        <div className="w-full max-w-md">
          <Link href="/" className="mb-10 flex items-center gap-2.5 lg:hidden"><LogoMark /><span className="font-semibold tracking-tight">KAN Growth Engine</span></Link>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">{title}</h1>
          {description && <div className="mt-2 text-sm text-slate-600">{description}</div>}
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-6 text-center text-sm text-slate-600">{footer}</div>}
        </div>
      </main>
    </div>
  );
}

/** Shown in place of a form when the deployment is missing configuration. Lists variable names only, never values. */
export function SetupRequired({ missing }: { missing: string[] }) {
  return (
    <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
      <p className="font-semibold">This deployment is not configured yet</p>
      <p className="mt-1">Sign-in is unavailable until an administrator sets these environment variables and redeploys:</p>
      <ul className="mt-3 flex flex-wrap gap-1.5">{missing.map((m) => <li key={m}><code className="rounded bg-white px-1.5 py-0.5 text-xs ring-1 ring-amber-200">{m}</code></li>)}</ul>
      <p className="mt-3 text-xs text-amber-900">See the deployment runbook for the setup steps.</p>
    </div>
  );
}
