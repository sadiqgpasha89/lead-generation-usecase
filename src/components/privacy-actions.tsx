"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client";

/** Completes an access request and downloads the bundle as a JSON file. The bundle is not stored; only counts are recorded on the request. */
export function AccessDownload({ requestId }: { requestId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if (!window.confirm("Collect everything held about this person and complete the request? The file contains personal data. Handle it securely.")) return;
    setBusy(true); setError("");
    try {
      const bundle = await api<Record<string, unknown>>(`privacy/requests/${requestId}/access`, {});
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `access-request-${requestId.slice(0, 8)}.json`; a.click();
      URL.revokeObjectURL(url);
      router.refresh();
    } catch (e) { setError((e as { message?: string }).message ?? "The request could not be completed."); }
    finally { setBusy(false); }
  }
  return <span><button className="btn btn-sm btn-primary" onClick={run} disabled={busy}>{busy ? "Collecting…" : "Collect and download"}</button>{error && <span role="alert" className="ml-2 text-sm text-red-800">{error}</span>}</span>;
}
