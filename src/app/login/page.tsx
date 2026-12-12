import type { Metadata } from "next";
import { LoginForm } from "@/components/public-forms";
import { env } from "@/lib/env";

export const metadata: Metadata = { title: "Sign in" };

const DEMO: [string, string][] = [["owner@demo.example", "Owner"], ["marketing.manager@demo.example", "Marketing manager"], ["marketer@demo.example", "Marketer"], ["sales.manager@demo.example", "Sales manager"], ["analyst@demo.example", "Analyst"], ["auditor@demo.example", "Auditor"]];

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sso = (await searchParams).sso === "failed";
  const demo = env().DEMO_MODE;
  return (
    <main className="mx-auto mt-16 max-w-md px-4">
      <h1 className="mb-1 text-2xl font-semibold">KAN Growth Engine</h1>
      <p className="mb-5 text-sm text-slate-600">Evidence-backed account intelligence and supervised outreach.</p>
      {demo && <p className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">Demo environment: all companies, people, signals and results are fictional.</p>}
      <div className="card"><LoginForm demoAccounts={demo ? DEMO : []} notice={sso ? "Single sign-on did not complete. Try again or contact your administrator." : undefined} /></div>
    </main>
  );
}
