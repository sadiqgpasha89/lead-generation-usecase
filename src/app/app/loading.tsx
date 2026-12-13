/** Skeleton shown while a workspace page streams in. */
export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="animate-pulse space-y-6">
      <span className="sr-only">Loading…</span>
      <div className="space-y-2"><div className="h-7 w-56 rounded-lg bg-slate-200" /><div className="h-4 w-96 max-w-full rounded bg-slate-200/70" /></div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-28 rounded-xl border border-slate-200 bg-white" />)}</div>
      <div className="h-72 rounded-xl border border-slate-200 bg-white" />
    </div>
  );
}
