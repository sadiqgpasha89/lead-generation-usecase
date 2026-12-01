import type { Metadata } from "next";
import Link from "next/link";
import { ResetPasswordForm } from "@/components/public-forms";
import { verifyResetToken } from "@/modules/auth/password-reset";

export const metadata: Metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const valid = await verifyResetToken(token);
  return (
    <main className="mx-auto mt-16 max-w-md px-4">
      <h1 className="mb-1 text-2xl font-semibold">Set a new password</h1>
      <div className="card mt-4">
        {valid ? <ResetPasswordForm token={token} /> : (
          <div className="space-y-3 text-sm">
            <p className="text-red-800">This password reset link is invalid or has expired.</p>
            <Link className="link" href="/forgot-password">Request a new reset link</Link>
          </div>
        )}
      </div>
    </main>
  );
}
