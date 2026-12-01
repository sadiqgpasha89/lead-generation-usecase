import { sha256 } from "@/lib/crypto";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { invalid } from "@/lib/errors";
import { clientIp, errorResponse, json, readText } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { processWebhook, SIGNATURE_HEADER } from "@/modules/outreach/webhooks";
import { processResendWebhook } from "@/modules/outreach/provider-webhooks";
import { requestClassification } from "@/workflows/jobs";

const ALLOWED_PROVIDERS = new Set(["mock-email", "resend", "http_smtp"]);

export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      const { provider } = await params;
      if (!ALLOWED_PROVIDERS.has(provider)) throw invalid("Unknown email webhook provider.");
      await rateLimit(`webhook:${provider}:${sha256(clientIp(request))}`, 600, 60);
      const raw = await readText(request);
      // Resend signs with the Svix scheme; every other provider uses the platform's canonical signed format.
      const result = provider === "resend"
        ? await processResendWebhook(raw, { id: request.headers.get("svix-id"), timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature") })
        : await processWebhook(provider, raw, request.headers.get(SIGNATURE_HEADER));
      if (!result) return json({ data: { ignored: true }, meta: { requestId } }, 202, requestId);
      if (result.replyId) await requestClassification(result.organizationId, result.replyId);
      return json({ data: { duplicate: result.duplicate }, meta: { requestId } }, 202, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  });
}
