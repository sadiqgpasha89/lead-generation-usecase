import { sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { ORG_COOKIE } from "@/modules/auth/context";
import { issueSessionCookie } from "@/modules/auth/session";
import { completeSso } from "@/modules/identity/sso";

export const dynamic = "force-dynamic";

const to = (path: string, cookies: string[] = []): Response => {
  const headers = new Headers({ location: `${env().APP_URL.replace(/\/$/, "")}${path}`, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 303, headers });
};

/** The identity provider redirects the browser here with a one-time code. Failures never say why. */
export async function GET(request: Request) {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      await rateLimit(`sso:callback:${sha256(clientIp(request))}`, 30, 60);
      const q = new URL(request.url).searchParams;
      const { authSubject, organizationId } = await completeSso({ code: q.get("code") ?? "", state: q.get("state") ?? "" });
      const session = await issueSessionCookie(authSubject);
      const org = `${ORG_COOKIE}=${organizationId}; Path=/; HttpOnly; SameSite=Lax${env().APP_URL.startsWith("https") ? "; Secure" : ""}`;
      return to("/app/overview", [session, org]);
    } catch {
      return to("/login?sso=failed");
    }
  });
}
