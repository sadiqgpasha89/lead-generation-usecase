"use client";

import { useState, type FormEvent } from "react";
import { api } from "./client";

export function LoginForm({ demoAccounts, notice }: { demoAccounts: [string, string][]; notice?: string }) {
  const [error, setError] = useState(notice ?? "");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [second, setSecond] = useState(false);
  const [backup, setBackup] = useState(false);
  async function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
      await api(backup ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp", { code });
      window.location.assign("/app/overview");
    } catch (err) {
      const m = (err as { message?: string }).message ?? "";
      setError(m.toLowerCase().includes("too many") || m.toLowerCase().includes("locked") ? m : "That code is not valid. Try again.");
      setBusy(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ twoFactorRedirect?: boolean }>("/api/auth/sign-in/email", { email, password: new FormData(e.currentTarget).get("password") });
      if (r.twoFactorRedirect) { setSecond(true); setBusy(false); return; }
      window.location.assign("/app/overview");
    } catch (err) {
      const message = (err as { message?: string }).message;
      // A rejected origin is a wrong address in the browser, not a wrong password.
      if (message?.toLowerCase().includes("invalid origin")) setError(`Sign-in is not allowed from ${window.location.origin}. Open the app at the address set in APP_URL (locally: http://localhost:3000).`);
      else setError(message?.includes("Too many") || message?.includes("single sign-on") ? message : "Email or password is incorrect.");
      setBusy(false);
    }
  }
  async function sso() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ redirectUrl?: string }>("/api/sso/start", { email });
      if (!result.redirectUrl) throw new Error("missing");
      window.location.assign(result.redirectUrl);
    } catch {
      setError("Single sign-on is not available for that email address. Enter your work email first.");
      setBusy(false);
    }
  }
  if (second) return (
    <form onSubmit={verify} className="space-y-3">
      <p className="text-sm">{backup ? "Enter one of your backup codes." : "Enter the 6-digit code from your authenticator app."}</p>
      <label className="block text-sm font-medium">{backup ? "Backup code" : "Code"}<input className="input mt-1" name="code" required autoFocus autoComplete="one-time-code" inputMode={backup ? "text" : "numeric"} /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <button className="btn btn-primary w-full" disabled={busy}>{busy ? "Checking…" : "Verify"}</button>
      <button type="button" className="btn w-full" onClick={() => { setBackup(!backup); setError(""); }}>{backup ? "Use authenticator code" : "Use a backup code"}</button>
    </form>
  );
  return (
    <form onSubmit={submit} method="post" className="space-y-3">
      <label className="block text-sm font-medium text-slate-800">Work email<input className="input mt-1.5" type="email" name="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      <label className="block text-sm font-medium text-slate-800">Password<input className="input mt-1.5" type="password" name="password" required autoComplete="current-password" /></label>
      <p className="-mt-1 text-right text-xs"><a className="link" href="/forgot-password">Forgot password?</a></p>
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{error}</p>}
      <button className="btn btn-primary w-full py-2.5" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      <div className="flex items-center gap-3 text-xs text-slate-500" aria-hidden="true"><span className="h-px flex-1 bg-slate-200" />or<span className="h-px flex-1 bg-slate-200" /></div>
      <button type="button" className="btn w-full py-2.5" disabled={busy || !email} onClick={sso}>Sign in with single sign-on</button>
      {demoAccounts.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-xs font-semibold text-slate-800">Try a demo role</p>
          <p className="mb-3 mt-0.5 text-xs text-slate-600">Fills the email. The password is the <code>DEMO_PASSWORD</code> set for this environment.</p>
          <div className="flex flex-wrap gap-1.5">{demoAccounts.map(([address, label]) => <button key={address} type="button" aria-pressed={email === address} className={`btn btn-sm ${email === address ? "border-indigo-500 bg-indigo-50 text-indigo-800" : ""}`} onClick={() => setEmail(address)}>{label}</button>)}</div>
        </div>
      )}
    </form>
  );
}

export function AcceptInviteForm({ token, email }: { token: string; email: string }) {
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    try {
      await api("/api/invitations/accept", { token, name: data.get("name"), password: data.get("password") });
      setDone(true);
    } catch (err) {
      const x = err as { message: string; details?: string[] };
      setError([x.message, ...(x.details ?? [])].join(" "));
    }
  }
  if (done) return <p role="status">Invitation accepted. <a className="link" href="/login">Sign in</a>.</p>;
  return (
    <form onSubmit={submit} method="post" className="space-y-3">
      <p className="text-sm">Account: <strong>{email}</strong>. If you already have a password, it stays unchanged.</p>
      <label className="block text-sm font-medium">Your name<input className="input mt-1" name="name" required minLength={2} /></label>
      <label className="block text-sm font-medium">Password (12+ characters)<input className="input mt-1" name="password" type="password" required minLength={12} autoComplete="new-password" /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <button className="btn btn-primary w-full">Join workspace</button>
    </form>
  );
}

export function UnsubscribeForm({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  if (state === "done") return <p role="status">You have been unsubscribed. No further messages will be sent to this address.</p>;
  return (
    <div className="space-y-3">
      <p>Stop all future messages from this sender?</p>
      <button className="btn btn-primary" disabled={state === "busy"} onClick={async () => { setState("busy"); try { await api(`/api/unsubscribe/${encodeURIComponent(token)}`); setState("done"); } catch { setState("error"); } }}>Unsubscribe</button>
      {state === "error" && <p role="alert" className="text-sm text-red-800">This link is not valid. Reply to the message with &quot;unsubscribe&quot; instead.</p>}
    </div>
  );
}

export function ForgotPasswordForm() {
  const [done, setDone] = useState(false);
  const [devToken, setDevToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    try {
      const res = await api<{ devToken?: string }>("/api/password-reset/request", { email: new FormData(e.currentTarget).get("email") });
      setDevToken(res.devToken ?? null);
      setDone(true);
    } catch (err) {
      setError((err as { message?: string }).message ?? "Unable to process request.");
    }
  }
  if (done) {
    return (
      <div className="space-y-3 text-sm" role="status">
        <p>If an active account matches that email, a single-use reset token has been generated.</p>
        {devToken && <p className="rounded bg-amber-50 p-2 text-amber-900">Local/test reset link: <a className="link font-medium" href={`/reset-password/${encodeURIComponent(devToken)}`}>Open reset form</a></p>}
      </div>
    );
  }
  return (
    <form onSubmit={submit} method="post" className="space-y-3">
      <label className="block text-sm font-medium">Work email<input className="input mt-1" name="email" type="email" required autoComplete="username" /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <button className="btn btn-primary w-full">Request reset link</button>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const data = new FormData(e.currentTarget);
    if (data.get("password") !== data.get("confirm")) {
      setError("Passwords do not match.");
      return;
    }
    try {
      await api("/api/password-reset/complete", { token, password: data.get("password") });
      setDone(true);
    } catch (err) {
      const x = err as { message?: string; details?: string[] };
      setError([x.message, ...(x.details ?? [])].filter(Boolean).join(" "));
    }
  }
  if (done) return <p role="status" className="text-sm">Password updated and existing sessions signed out. <a className="link" href="/login">Sign in</a>.</p>;
  return (
    <form onSubmit={submit} method="post" className="space-y-3">
      <label className="block text-sm font-medium">New password (12+ characters)<input className="input mt-1" name="password" type="password" required minLength={12} autoComplete="new-password" /></label>
      <label className="block text-sm font-medium">Confirm password<input className="input mt-1" name="confirm" type="password" required minLength={12} autoComplete="new-password" /></label>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <button className="btn btn-primary w-full">Update password</button>
    </form>
  );
}

/** One-click entry to a fictional demo role. Only rendered on demo deployments. */
export function DemoSignIn({ roles }: { roles: [string, string, string][] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  async function enter(role: string) {
    setBusy(role);
    setError("");
    try {
      await api("/api/demo/sign-in", { role });
      window.location.assign("/app/overview");
    } catch (err) {
      setError((err as { message?: string }).message ?? "The demo could not be opened. Try again.");
      setBusy(null);
    }
  }
  return (
    <div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {roles.map(([role, label, hint]) => (
          <li key={role}>
            <button type="button" disabled={busy !== null} onClick={() => enter(role)} className="group flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left shadow-xs transition hover:border-indigo-400 hover:shadow-lift disabled:cursor-wait disabled:opacity-70">
              <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-sky-500 text-xs font-semibold text-white">{label.split(" ").map((w) => w[0]?.toUpperCase()).join("").slice(0, 2)}</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900 group-hover:text-indigo-700">{busy === role ? "Opening…" : label}</span>
                <span className="block text-xs text-slate-600">{hint}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{error}</p>}
    </div>
  );
}
