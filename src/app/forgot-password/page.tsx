import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/auth-shell";
import { ForgotPasswordForm } from "@/components/public-forms";

export const metadata: Metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <AuthShell title="Reset your password" description="We will email a single-use reset link if the address belongs to an account." footer={<Link className="link" href="/login">Back to sign in</Link>}>
      <ForgotPasswordForm />
    </AuthShell>
  );
}
