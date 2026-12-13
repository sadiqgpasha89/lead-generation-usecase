import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/auth-shell";
import { ResetPasswordForm } from "@/components/public-forms";
import { verifyResetToken } from "@/modules/auth/password-reset";

export const metadata: Metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const valid = await verifyResetToken(token);
  return (
    <AuthShell title="Set a new password" footer={<Link className="link" href="/login">Back to sign in</Link>}>
      {valid ? <ResetPasswordForm token={token} /> : (
        <div role="alert" className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm">
          <p className="text-red-900">This password reset link is invalid or has expired.</p>
          <Link className="link" href="/forgot-password">Request a new reset link</Link>
        </div>
      )}
    </AuthShell>
  );
}
