import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell, SetupRequired } from "@/components/auth-shell";
import { DemoSignIn, LoginForm } from "@/components/public-forms";
import { configurationProblems, demoPassword, env } from "@/lib/env";
import { DEMO_ROLES } from "@/modules/auth/public-demo";

export const metadata: Metadata = { title: "Sign in" };

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sso = (await searchParams).sso === "failed";
  const missing = configurationProblems();
  if (missing.length) {
    return <AuthShell title="Sign in" description="Evidence-backed account intelligence and supervised outreach."><SetupRequired missing={missing} /></AuthShell>;
  }
  const e = env();
  const demo = e.DEMO_MODE && Boolean(demoPassword(e));
  const form = <LoginForm demoAccounts={[]} notice={sso ? "Single sign-on did not complete. Try again or contact your administrator." : undefined} />;
  if (!demo) {
    return <AuthShell title="Welcome back" description="Sign in to your KAN Growth Engine workspace." footer={<Link className="link" href="/">About the product</Link>}>{form}</AuthShell>;
  }
  return (
    <AuthShell
      title="Explore the live demo"
      description="Pick a role to enter a fully populated workspace. No sign-up needed."
      footer={<Link className="link" href="/">About the product</Link>}
    >
      <p className="mb-5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"><strong className="font-semibold">Demo workspace.</strong> Every company, person, signal and result is fictional. Email is simulated and never sent{e.PUBLIC_DEMO ? ", and security and integration settings are locked" : ""}.</p>
      <DemoSignIn roles={DEMO_ROLES} />
      <details className="mt-8 rounded-xl border border-slate-200 p-4">
        <summary className="cursor-pointer text-sm font-medium text-slate-700">Sign in with an email and password</summary>
        <div className="mt-4">{form}</div>
      </details>
    </AuthShell>
  );
}
