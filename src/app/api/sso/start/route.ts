import { sha256 } from "@/lib/crypto";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { assertSameOrigin, clientIp, errorResponse, json, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { startInput, startSso } from "@/modules/identity/sso";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      assertSameOrigin(request);
      await rateLimit(`sso:start:${sha256(clientIp(request))}`, 20, 60);
      return json({ data: await startSso(await readJson(request, startInput)), meta: { requestId } }, 200, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  });
}
