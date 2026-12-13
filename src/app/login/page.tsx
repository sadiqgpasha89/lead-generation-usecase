import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell, SetupRequired } from "@/components/auth-shell";
import { LoginForm } from "@/components/public-forms";
import { configurationProblems, env } from "@/lib/env";

export const metadata: Metadata = { title: "Sign in" };

const DEMO: [string, string][] = [["owner@demo.example", "Owner"], ["marketing.manager@demo.example", "Marketing manager"], ["marketer@demo.example", "Marketer"], ["sales.manager@demo.example", "Sales manager"], ["analyst@demo.example", "Analyst"], ["auditor@demo.example", "Auditor"]];

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sso = (await searchParams).sso === "failed";
  const missing = configurationProblems();
  if (missing.length) {
    return <AuthShell title="Sign in" description="Evidence-backed account intelligence and supervised outreach."><SetupRequired missing={missing} /></AuthShell>;
  }
  const demo = env().DEMO_MODE;
  return (
    <AuthShell title="Welcome back" description="Sign in to your KAN Growth Engine workspace." footer={<Link className="link" href="/">About the product</Link>}>
      {demo && <p className="mb-5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"><strong className="font-semibold">Demo workspace.</strong> All companies, people, signals and results are fictional; email is simulated.</p>}
      <LoginForm demoAccounts={demo ? DEMO : []} notice={sso ? "Single sign-on did not complete. Try again or contact your administrator." : undefined} />
    </AuthShell>
  );
}
