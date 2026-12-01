import { sha256 } from "@/lib/crypto";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { assertSameOrigin, clientIp, errorResponse, json, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { forgotPasswordInput, requestPasswordReset } from "@/modules/auth/password-reset";

export async function POST(request: Request) {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      assertSameOrigin(request);
      await rateLimit(`pwd-reset-req:${sha256(clientIp(request))}`, 8, 300);
      const body = await readJson(request, forgotPasswordInput);
      return json({ data: await requestPasswordReset(body.email), meta: { requestId } }, 200, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  });
}
