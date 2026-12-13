import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { demoPassword, env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { assertSameOrigin, clientIp, errorResponse, newRequestId, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { auth } from "@/modules/auth/auth";
import { DEMO_ROLES, demoLogin } from "@/modules/auth/public-demo";

export const dynamic = "force-dynamic";

const input = z.object({ role: z.enum(DEMO_ROLES.map(([r]) => r) as [string, ...string[]]) });

/** One-click sign-in to a fictional demo login. Exists only in demo mode; never reachable on a real production deployment. */
export async function POST(request: Request) {
  const requestId = newRequestId();
  try {
    const e = env();
    const password = demoPassword(e);
    if (!e.DEMO_MODE || !password) throw new AppError("NOT_FOUND", "Demo sign-in is not available here.");
    assertSameOrigin(request);
    await rateLimit(`demo-signin:${sha256(clientIp(request))}`, 20, 60);
    const { role } = await readJson(request, input);
    const email = demoLogin(role as (typeof DEMO_ROLES)[number][0]);
    return await auth().api.signInEmail({ body: { email, password }, headers: request.headers, asResponse: true });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
