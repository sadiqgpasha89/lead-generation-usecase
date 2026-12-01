import type { Metadata } from "next";
import Link from "next/link";
import { ForgotPasswordForm } from "@/components/public-forms";

export const metadata: Metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <main className="mx-auto mt-16 max-w-md px-4">
      <h1 className="mb-1 text-2xl font-semibold">Reset password</h1>
      <p className="mb-5 text-sm text-slate-600">Request a single-use password reset link for your KAN Growth Engine account.</p>
      <div className="card">
        <ForgotPasswordForm />
        <p className="mt-4 text-center text-sm"><Link className="link" href="/login">Back to sign in</Link></p>
      </div>
    </main>
  );
}
