import { toNextJsHandler } from "better-auth/next-js";
import { errorResponse, clientIp, newRequestId } from "@/lib/http";
import { sha256 } from "@/lib/crypto";
import { rateLimit } from "@/lib/rate-limit";
import { auth } from "@/modules/auth/auth";

export const dynamic = "force-dynamic";

const ALLOWED = new Set(["sign-in/email", "sign-out", "get-session"]);
const allowed = (request: Request): boolean => ALLOWED.has(new URL(request.url).pathname.replace("/api/auth/", ""));

export async function GET(request: Request) {
  if (!allowed(request)) return new Response(null, { status: 404 });
  return toNextJsHandler(auth()).GET(request);
}

export async function POST(request: Request) {
  if (!allowed(request)) return new Response(null, { status: 404 });
  const requestId = newRequestId();
  try {
    if (request.url.endsWith("sign-in/email")) await rateLimit(`signin:${sha256(clientIp(request))}`, 10, 60);
  } catch (error) {
    return errorResponse(error, requestId);
  }
  return toNextJsHandler(auth()).POST(request);
}
