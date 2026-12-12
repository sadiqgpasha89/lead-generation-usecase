import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { systemDb } from "@/db/client";
import { authAccount, authSession, authTwoFactor, authUser, authVerification } from "@/db/schema";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { recordAuthEvent } from "./events";
import { assertPasswordAllowed, MAX_SESSION_HOURS } from "./policy";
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
    // The cookie lives for the longest policy allows (24 h). The per-organization limits and the idle timeout are enforced in resolveSession,
    // which records activity itself, so Better Auth's own refresh is switched off.
    session: { expiresIn: 60 * 60 * MAX_SESSION_HOURS, disableSessionRefresh: true },
    telemetry: { enabled: false },
    logger: { disabled: true },
    hooks: {
      // Failed password attempts for a known address are attributed to that person and recorded for the organization's security timeline.
      after: createAuthMiddleware(async (c) => {
        const failed = c.context.returned instanceof APIError || c.context.returned instanceof Error;
        if (!failed) return;
        const forwardedFor = c.headers?.get("x-forwarded-for") ?? null;
        if (c.path === "/sign-in/email") await recordAuthEvent({ kind: "sign_in_failed", email: (c.body as { email?: string } | undefined)?.email, forwardedFor });
      }),
      // Organisations that enforce SSO cannot be entered with a password (owners keep a break-glass path).
      before: createAuthMiddleware(async (c) => {
        // The password rules also apply when a signed-in person changes their own password through the auth endpoints.
        if (c.path === "/change-password" || c.path === "/set-password") {
          const session = await getSessionFromCtx(c);
          const pw = (c.body as { newPassword?: unknown } | undefined)?.newPassword;
          if (!session || typeof pw !== "string") return;
          try { await assertPasswordAllowed(pw, session.user.email); } catch (error) {
            if (error instanceof AppError) throw new APIError("BAD_REQUEST", { message: [error.message, ...error.details].join(" ") });
            throw error;
          }
          return;
        }
        if (c.path !== "/sign-in/email") return;
        const email = (c.body as { email?: unknown } | undefined)?.email;
        if (typeof email !== "string") return;
        try { await assertPasswordSignInAllowed(email); } catch (error) {
          if (error instanceof AppError) throw new APIError("FORBIDDEN", { message: error.message });
          throw error;
        }
      }),
    },
    databaseHooks: { session: { create: { after: async (session) => { await recordAuthEvent({ kind: "sign_in_succeeded", authSubject: session.userId, forwardedFor: session.ipAddress }); } } } },
    plugins: [twoFactor({ issuer: "KAN Growth Engine" }), nextCookies()],
  });
}

const store = globalThis as unknown as { __kanAuth?: ReturnType<typeof create> };
export const auth = () => (store.__kanAuth ??= create());
