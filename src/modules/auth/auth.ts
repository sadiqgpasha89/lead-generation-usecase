import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { systemDb } from "@/db/client";
import { authAccount, authSession, authUser, authVerification } from "@/db/schema";
import { env } from "@/lib/env";

function create() {
  const e = env();
  return betterAuth({
    baseURL: e.APP_URL,
    secret: e.AUTH_SECRET,
    database: drizzleAdapter(systemDb(), {
      provider: "pg",
      schema: { user: authUser, session: authSession, account: authAccount, verification: authVerification },
    }),
    // Accounts are created by administrators through invitations; there is no public sign-up.
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    session: { expiresIn: 60 * 60 * 8, updateAge: 60 * 30 },
    // Every address Vercel serves this deployment on is trusted; any other origin is rejected.
    trustedOrigins: [e.APP_URL, ...[process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].filter((h): h is string => Boolean(h)).map((h) => `https://${h}`)],
    telemetry: { enabled: false },
    logger: { disabled: true },
    plugins: [nextCookies()],
  });
}

const store = globalThis as unknown as { __kanAuth?: ReturnType<typeof create> };
export const auth = () => (store.__kanAuth ??= create());
