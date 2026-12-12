import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { systemDb } from "@/db/client";
import { authAccount, authSession, authTwoFactor, authUser, authVerification } from "@/db/schema";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { assertPasswordSignInAllowed } from "@/modules/identity/enforcement";

function create() {
  const e = env();
  return betterAuth({
    baseURL: e.APP_URL,
    secret: e.AUTH_SECRET,
    database: drizzleAdapter(systemDb(), {
      provider: "pg",
      schema: { user: authUser, session: authSession, account: authAccount, verification: authVerification, twoFactor: authTwoFactor },
    }),
    // Accounts are created by administrators through invitations; there is no public sign-up.
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    session: { expiresIn: 60 * 60 * 8, updateAge: 60 * 30 },
    telemetry: { enabled: false },
    logger: { disabled: true },
    hooks: {
      // Organisations that enforce SSO cannot be entered with a password (owners keep a break-glass path).
      before: createAuthMiddleware(async (c) => {
        if (c.path !== "/sign-in/email") return;
        const email = (c.body as { email?: unknown } | undefined)?.email;
        if (typeof email !== "string") return;
        try { await assertPasswordSignInAllowed(email); } catch (error) {
          if (error instanceof AppError) throw new APIError("FORBIDDEN", { message: error.message });
          throw error;
        }
      }),
    },
    plugins: [twoFactor({ issuer: "KAN Growth Engine" }), nextCookies()],
  });
}

const store = globalThis as unknown as { __kanAuth?: ReturnType<typeof create> };
export const auth = () => (store.__kanAuth ??= create());
