import { clientIp, errorResponse, json, newRequestId, readText } from "@/lib/http";
import { sha256 } from "@/lib/crypto";
import { rateLimit } from "@/lib/rate-limit";
import { processWebhook, SIGNATURE_HEADER } from "@/modules/outreach/webhooks";
import { requestClassification } from "@/workflows/jobs";

export async function POST(request: Request) {
  const requestId = newRequestId();
  try {
    await rateLimit(`webhook:${sha256(clientIp(request))}`, 600, 60);
    const result = await processWebhook("mock-email", await readText(request), request.headers.get(SIGNATURE_HEADER));
    // Safe on redelivery: the classification run is keyed by reply id.
    if (result.replyId) await requestClassification(result.organizationId, result.replyId);
    return json({ data: { duplicate: result.duplicate }, meta: { requestId } }, 202, requestId);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
