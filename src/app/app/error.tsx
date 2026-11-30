"use client";

export default function ErrorState({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="card max-w-lg">
      <h1 className="text-lg font-semibold">This page could not be loaded</h1>
      <p className="mt-1 text-sm text-slate-600">Try again. If it persists, report reference {error.digest ?? "unavailable"}.</p>
      <button className="btn btn-primary mt-3" onClick={reset}>Retry</button>
    </div>
  );
}
