"use client";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useState, type FormEvent } from "react";
import { api } from "./client";

type Setup = { totpURI: string; backupCodes: string[]; qr: string; secret: string };
const message = (e: unknown) => (e as { message?: string }).message ?? "That did not work. Please try again.";

/** Two-factor enrolment for the signed-in member: password, scan, confirm with a code, then save backup codes. */
export function MfaPanel({ enrolled }: { enrolled: boolean }) {
  const router = useRouter();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  const password = (e: FormEvent<HTMLFormElement>) => String(new FormData(e.currentTarget).get("password") ?? "");

  const start = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const pw = password(e); return run(async () => {
    const r = await api<{ totpURI: string; backupCodes: string[] }>("/api/auth/two-factor/enable", { password: pw, issuer: "KAN Growth Engine" });
    setSetup({ ...r, qr: await QRCode.toDataURL(r.totpURI, { margin: 1, width: 192 }), secret: new URL(r.totpURI).searchParams.get("secret") ?? "" });
  }); };
  const confirm = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const code = String(new FormData(e.currentTarget).get("code") ?? "").trim(); return run(async () => {
    await api("/api/auth/two-factor/verify-totp", { code });
    setCodes(setup!.backupCodes);
    setSetup(null);
  }); };
  const regenerate = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const pw = password(e); return run(async () => {
    const r = await api<{ backupCodes: string[] }>("/api/auth/two-factor/generate-backup-codes", { password: pw });
    setCodes(r.backupCodes);
  }); };
  const disable = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const pw = password(e); return run(async () => {
    await api("/api/auth/two-factor/disable", { password: pw });
    router.refresh();
  }); };

  if (codes) return (
    <div className="space-y-2">
      <p className="text-sm">Save these backup codes somewhere safe. Each works once if you lose your authenticator. They are shown only now.</p>
      <ul className="grid grid-cols-2 gap-1 font-mono text-sm" aria-label="Backup codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <button className="btn btn-primary" onClick={() => { setCodes(null); router.refresh(); }}>I have saved them</button>
    </div>
  );
  if (setup) return (
    <form onSubmit={confirm} className="space-y-3">
      <p className="text-sm">Scan this code with an authenticator app, or enter the key by hand. Then type the 6-digit code it shows.</p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={setup.qr} alt="QR code for your authenticator app" width={192} height={192} />
      <p className="text-sm">Key: <code className="select-all break-all">{setup.secret}</code></p>
      <label className="block text-sm font-medium">Code<input className="input mt-1 max-w-40" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>{busy ? "Checking…" : "Turn on two-factor"}</button>
    </form>
  );
  const pw = <label className="block text-sm font-medium">Current password<input className="input mt-1 max-w-xs" type="password" name="password" required autoComplete="current-password" /></label>;
  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      {enrolled ? (<>
        <form onSubmit={regenerate} className="space-y-2"><p className="text-sm font-medium">New backup codes</p>{pw}<button className="btn" disabled={busy}>Replace backup codes</button></form>
        <form onSubmit={disable} className="space-y-2"><p className="text-sm font-medium">Turn off two-factor</p>{pw}<button className="btn btn-danger" disabled={busy}>Turn off</button></form>
      </>) : (
        <form onSubmit={start} className="space-y-2">{pw}<button className="btn btn-primary" disabled={busy}>{busy ? "Starting…" : "Set up two-factor"}</button></form>
      )}
    </div>
  );
}
