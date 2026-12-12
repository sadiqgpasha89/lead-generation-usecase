import { sha256 } from "@/lib/crypto";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { env } from "@/lib/env";
import { clientIp, errorResponse, json, readText } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { processHubSpotWebhook } from "@/modules/crm/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      await rateLimit(`webhook:hubspot:${sha256(clientIp(request))}`, 600, 60);
      const body = await readText(request);
      // HubSpot signs the public URL it called, so build it from APP_URL rather than trusting proxy-rewritten request.url.
      const url = `${env().APP_URL.replace(/\/$/, "")}${new URL(request.url).pathname}${new URL(request.url).search}`;
      const result = await processHubSpotWebhook({ method: request.method, url, body, timestamp: request.headers.get("x-hubspot-request-timestamp"), signature: request.headers.get("x-hubspot-signature-v3") });
      return json({ data: result, meta: { requestId } }, 200, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  });
}
