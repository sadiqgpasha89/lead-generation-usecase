import { toNextJsHandler } from "better-auth/next-js";
import { errorResponse, clientIp, newRequestId } from "@/lib/http";
import { sha256 } from "@/lib/crypto";
import { rateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { auth } from "@/modules/auth/auth";
import { PUBLIC_DEMO_LOCKED_AUTH } from "@/modules/auth/public-demo";

export const dynamic = "force-dynamic";

// Two-factor enrolment (Settings → Security) and the second sign-in step call these directly.
const ALLOWED = new Set(["sign-in/email", "sign-out", "get-session", "two-factor/enable", "two-factor/disable", "two-factor/verify-totp", "two-factor/verify-backup-code", "two-factor/generate-backup-codes"]);
const allowed = (request: Request): boolean => {
  const path = new URL(request.url).pathname.replace("/api/auth/", "");
  // A public demo shares its logins between visitors, so nobody may put a second factor on them.
  return ALLOWED.has(path) && !(env().PUBLIC_DEMO && PUBLIC_DEMO_LOCKED_AUTH.has(path));
};

export async function GET(request: Request) {
  if (!allowed(request)) return new Response(null, { status: 404 });
  return toNextJsHandler(auth()).GET(request);
}

export async function POST(request: Request) {
  if (!allowed(request)) return new Response(null, { status: 404 });
  const requestId = newRequestId();
  try {
    if (request.url.endsWith("sign-in/email")) await rateLimit(`signin:${sha256(clientIp(request))}`, 10, 60);
    // Second-factor codes are six digits: limit guesses per address as well as Better Auth's own per-session checks.
    else if (request.url.includes("/two-factor/verify")) await rateLimit(`2fa:${sha256(clientIp(request))}`, 10, 60);
  } catch (error) {
    return errorResponse(error, requestId);
  }
  return toNextJsHandler(auth()).POST(request);
}
