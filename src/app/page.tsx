import type { Metadata } from "next";
import Link from "next/link";
import { Icon, LogoMark, type IconName } from "@/components/icons";

export const metadata: Metadata = {
  title: { absolute: "KAN Growth Engine: evidence-backed B2B account intelligence and supervised outreach" },
  description: "Find the accounts that fit, see the evidence behind every score, and run outreach that only goes out after a person approves it.",
};

/*
 * Public product page. It reads no configuration and no database, so it renders even before a deployment is set up.
 * Copy describes product capabilities only: no customer results, logos, certifications or pricing are claimed.
 */

const FEATURES: [IconName, string, string][] = [
  ["compass", "Account discovery", "Search licensed providers or import CSVs, with every company record de-duplicated and kept with its source and retrieval date."],
  ["sliders", "Explainable scoring", "Eight-dimension ICP and readiness scores calculated by versioned, reproducible code. Every point has a reason you can open."],
  ["bolt", "Buying signals", "Hiring, funding, expansion and technology signals with evidence links, confidence, review states and freshness decay."],
  ["users", "Buying committee", "Map decision-makers by role, see coverage gaps, and keep the lawful basis for each contact on record."],
  ["pen", "Content studio", "AI drafts grounded in your knowledge base, run through deterministic quality checks for unsupported claims before review."],
  ["check", "Approval gates", "First activations, new audiences, new templates and budget changes wait for a named approver. Approvals are tied to the exact content."],
  ["send", "Supervised outreach", "Eligibility, suppression, sender health, rate limits and the kill switch are checked again just before each message is sent."],
  ["funnel", "Pipeline & attribution", "Hand qualified replies to sales, track opportunities and meetings, and compare first-touch, last-touch and linear attribution."],
  ["scroll", "Audit everything", "An append-only record of approvals, sends, suppressions, consent changes and configuration, exportable as CSV."],
];

const STEPS: [string, string][] = [
  ["Define your ICP", "Set the industries, regions, sizes and personas you serve, plus the weights behind each score."],
  ["Research with evidence", "Agents gather facts and signals. Each claim cites a source, or is marked as an inference or unknown."],
  ["Draft and approve", "Campaigns and copy are drafted, checked and queued for approval. Nothing goes out unapproved."],
  ["Engage and hand off", "Replies are classified, opt-outs honoured immediately, and qualified interest routed to the pipeline."],
];

const GUARDRAILS: [IconName, string][] = [
  ["lock", "Tenant isolation with row-level security"],
  ["shield", "Global and workspace suppression lists"],
  ["eye", "Masked personal data and role-based access"],
  ["pulse", "One-click organization-wide kill switch"],
];

const PREVIEW: [string, string, number, string][] = [
  ["Aravali Freight Systems", "Logistics · India", 87, "Priority"],
  ["Harbourlight Logistics", "Logistics · UAE", 80, "Priority"],
  ["Indus Meridian Bank", "Financial services · India", 79, "Qualified"],
  ["Deccan Crest Pharma", "Pharmaceuticals · India", 78, "Qualified"],
];

function ProductPreview() {
  return (
    <figure className="relative" aria-label="Illustration of the accounts workspace using fictional demo data">
      <div aria-hidden="true" className="absolute -inset-6 rounded-[2rem] bg-gradient-to-tr from-indigo-500/25 via-sky-400/15 to-transparent blur-2xl" />
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-slate-900/80 shadow-2xl ring-1 ring-white/10 backdrop-blur">
        <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-3">
          <span className="h-2.5 w-2.5 rounded-full bg-slate-600" /><span className="h-2.5 w-2.5 rounded-full bg-slate-600" /><span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
          <span className="ml-3 rounded-md bg-white/5 px-2 py-0.5 text-[11px] text-slate-400">Accounts · sorted by score</span>
        </div>
        <div className="grid grid-cols-3 gap-3 p-4">
          {[["Qualified accounts", "7"], ["Usable contacts", "26"], ["Pending approvals", "1"]].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-white/10 bg-white/5 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{k}</p>
              <p className="mt-1 text-xl font-semibold text-white tabular-nums">{v}</p>
            </div>
          ))}
        </div>
        <ul className="divide-y divide-white/5 px-4 pb-2">
          {PREVIEW.map(([name, meta, score, label]) => (
            <li key={name} className="flex items-center gap-3 py-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-white/10 text-xs font-semibold text-slate-200">{name.slice(0, 2).toUpperCase()}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-100">{name}</span>
                <span className="block text-[11px] text-slate-400">{meta}</span>
              </span>
              <span className="hidden h-1.5 w-24 rounded-full bg-white/10 sm:block"><span className="block h-1.5 rounded-full bg-gradient-to-r from-indigo-400 to-sky-400" style={{ width: `${score}%` }} /></span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${score >= 80 ? "bg-emerald-400/15 text-emerald-300" : "bg-indigo-400/15 text-indigo-200"}`}>{score} · {label}</span>
            </li>
          ))}
        </ul>
        <div className="flex items-start gap-2 border-t border-white/10 bg-white/[0.03] px-4 py-3 text-[12px] text-slate-300">
          <span className="mt-0.5 text-sky-300"><Icon name="sparkles" /></span>
          <p><span className="font-medium text-white">Why 87?</span> ICP fit 24/25 · signal strength 18/20 · data confidence 14/15. Hiring signal sourced 6 days ago.</p>
        </div>
      </div>
      <figcaption className="mt-3 text-center text-xs text-slate-400">Illustration with fictional demo companies. Not real customer data or results.</figcaption>
    </figure>
  );
}

export default function Home() {
  return (
    <div className="bg-white">
      <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-md focus:bg-white focus:p-2">Skip to content</a>
      <header className="absolute inset-x-0 top-0 z-20">
        <nav aria-label="Primary" className="mx-auto flex max-w-7xl items-center justify-between px-6 py-5">
          <Link href="/" className="flex items-center gap-2.5 text-white"><LogoMark /><span className="font-semibold tracking-tight">KAN Growth Engine</span></Link>
          <div className="hidden items-center gap-8 text-sm text-slate-300 md:flex">
            <a className="hover:text-white" href="#features">Platform</a>
            <a className="hover:text-white" href="#how">How it works</a>
            <a className="hover:text-white" href="#trust">Trust &amp; safety</a>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/login" className="rounded-lg px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/10 hover:text-white">Sign in</Link>
            <Link href="/login" className="hidden rounded-lg bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 shadow-sm hover:bg-slate-100 sm:inline-flex">Open live demo</Link>
          </div>
        </nav>
      </header>

      <main id="content">
        <section className="relative isolate overflow-hidden bg-slate-950 pb-24 pt-32 sm:pt-40">
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[radial-gradient(60rem_40rem_at_15%_-10%,rgba(99,102,241,0.35),transparent),radial-gradient(40rem_30rem_at_90%_10%,rgba(14,165,233,0.25),transparent)]" />
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,rgba(255,255,255,0.04)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.04)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
          <div className="mx-auto grid max-w-7xl items-center gap-16 px-6 lg:grid-cols-[1.05fr_1fr]">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-medium text-indigo-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Supervised AI for B2B growth teams
              </p>
              <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-6xl sm:leading-[1.05]">
                Pipeline you can <span className="bg-gradient-to-r from-indigo-300 via-sky-300 to-cyan-200 bg-clip-text text-transparent">explain</span>, outreach you can <span className="bg-gradient-to-r from-indigo-300 via-sky-300 to-cyan-200 bg-clip-text text-transparent">trust</span>.
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-300">
                KAN Growth Engine finds the accounts that fit your ideal customer profile, shows the evidence behind every score, and drafts personalised campaigns that are only sent after a person approves them.
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-3">
                <Link href="/login" className="inline-flex items-center gap-2 rounded-xl bg-indigo-500 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/30 hover:bg-indigo-400">Explore the live demo <Icon name="arrowRight" /></Link>
                <a href="#how" className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-5 py-3 text-sm font-semibold text-white hover:bg-white/5">See how it works</a>
              </div>
              <p className="mt-5 text-xs text-slate-400">The demo workspace uses fictional companies and people. Email is simulated and never leaves the platform.</p>
            </div>
            <ProductPreview />
          </div>
        </section>

        <section aria-label="Built-in guardrails" className="border-b border-slate-200 bg-slate-50">
          <ul className="mx-auto grid max-w-7xl gap-4 px-6 py-8 sm:grid-cols-2 lg:grid-cols-4">
            {GUARDRAILS.map(([icon, text]) => (
              <li key={text} className="flex items-center gap-3 text-sm font-medium text-slate-700"><span className="grid h-9 w-9 place-items-center rounded-lg bg-white text-indigo-600 shadow-card ring-1 ring-slate-200"><Icon name={icon} /></span>{text}</li>
            ))}
          </ul>
        </section>

        <section id="features" className="scroll-mt-10 py-24">
          <div className="mx-auto max-w-7xl px-6">
            <div className="max-w-2xl">
              <p className="text-sm font-semibold text-indigo-600">One workspace, from research to revenue</p>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">Everything a growth team needs, with the evidence attached</h2>
              <p className="mt-4 text-lg text-slate-600">AI does the research and drafting. Code you can read applies the rules. People make the decisions.</p>
            </div>
            <ul className="mt-14 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(([icon, title, text]) => (
                <li key={title} className="group rounded-2xl border border-slate-200 bg-white p-6 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift">
                  <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-sky-500 text-white shadow-sm"><Icon name={icon} className="h-5 w-5" /></span>
                  <h3 className="mt-5 font-semibold text-slate-950">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">{text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="how" className="scroll-mt-10 bg-slate-950 py-24 text-white">
          <div className="mx-auto max-w-7xl px-6">
            <div className="max-w-2xl">
              <p className="text-sm font-semibold text-sky-300">How it works</p>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">From ideal customer profile to qualified meeting in four supervised steps</h2>
            </div>
            <ol className="mt-14 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
              {STEPS.map(([title, text], i) => (
                <li key={title} className="relative rounded-2xl border border-white/10 bg-white/[0.03] p-6">
                  <span className="text-sm font-semibold text-indigo-300 tabular-nums">0{i + 1}</span>
                  <h3 className="mt-3 font-semibold">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-400">{text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="trust" className="scroll-mt-10 py-24">
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-6 lg:grid-cols-2">
            <div>
              <p className="text-sm font-semibold text-indigo-600">Trust &amp; safety by design</p>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">AI can suggest. Only rules and people can send.</h2>
              <p className="mt-4 text-lg text-slate-600">Language models classify, research and draft. Eligibility, consent, scoring weights, budgets and suppression are enforced by deterministic code, and checked again right before each send.</p>
              <ul className="mt-8 space-y-4 text-sm text-slate-700">
                {["No LinkedIn scraping, CAPTCHA bypass or identity rotation: approved APIs, licensed providers and human workflows only.", "Facts about a company carry their source, retrieval time and confidence. Anything else is labelled an inference.", "Model, prompt version, tokens and cost are recorded for every agent run, without exposing hidden reasoning.", "Unsubscribes and complaints are honoured immediately, everywhere in the workspace."].map((t) => (
                  <li key={t} className="flex gap-3"><span className="mt-0.5 text-emerald-600"><Icon name="check" /></span>{t}</li>
                ))}
              </ul>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {[["8", "workspace roles, from owner to read-only auditor"], ["8", "scoring dimensions, each with its own reason"], ["13", "reply labels, including opt-out and complaint"], ["2×", "eligibility and suppression checks: at audience build and again before each send"]].map(([n, t]) => (
                <div key={t} className="rounded-2xl border border-slate-200 bg-gradient-to-b from-white to-slate-50 p-6 shadow-card">
                  <p className="text-4xl font-semibold tracking-tight text-slate-950 tabular-nums">{n}</p>
                  <p className="mt-2 text-sm text-slate-600">{t}</p>
                </div>
              ))}
              <p className="text-xs text-slate-500 sm:col-span-2">Product specifications, not customer outcomes.</p>
            </div>
          </div>
        </section>

        <section className="px-6 pb-24">
          <div className="relative isolate mx-auto max-w-7xl overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-600 via-indigo-700 to-sky-700 px-8 py-16 text-center shadow-xl sm:px-16">
            <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[radial-gradient(30rem_20rem_at_80%_0%,rgba(255,255,255,0.18),transparent)]" />
            <h2 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">See it with a full demo workspace</h2>
            <p className="mx-auto mt-4 max-w-xl text-indigo-100">Sign in as an owner, marketer, sales manager or auditor and explore accounts, signals, campaigns, approvals and the pipeline, all populated with fictional data.</p>
            <Link href="/login" className="mt-8 inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3 text-sm font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50">Open the demo <Icon name="arrowRight" /></Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-slate-500">
          <span className="flex items-center gap-2"><LogoMark className="h-6 w-6" /> KAN Growth Engine</span>
          <span>Evidence-backed account intelligence and supervised outreach.</span>
          <Link href="/login" className="font-medium text-slate-700 hover:text-indigo-700">Sign in</Link>
        </div>
      </footer>
    </div>
  );
}
