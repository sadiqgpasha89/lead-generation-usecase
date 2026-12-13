"use client";

export default function ErrorState({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="card mx-auto mt-10 max-w-lg text-center">
      <span aria-hidden="true" className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-red-50 text-red-700 ring-1 ring-red-200">!</span>
      <h1 className="mt-4 text-lg font-semibold">This page could not be loaded</h1>
      <p className="mt-1 text-sm text-slate-600">Try again. If it keeps happening, report reference <code className="rounded bg-slate-100 px-1">{error.digest ?? "unavailable"}</code>.</p>
      <button className="btn btn-primary mt-4" onClick={reset}>Try again</button>
    </div>
  );
}
