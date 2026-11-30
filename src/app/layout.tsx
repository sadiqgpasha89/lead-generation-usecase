import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = { title: { default: "KAN Growth Engine", template: "%s · KAN Growth Engine" }, description: "Evidence-backed B2B account intelligence and supervised outreach." };
// Every page is rendered per request so the CSP nonce applies and no tenant data is cached.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
