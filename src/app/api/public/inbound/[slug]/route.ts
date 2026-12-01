import { sha256 } from "@/lib/crypto";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { notFound } from "@/lib/errors";
import { clientIp, errorResponse, json, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { getPublicFormBySlug, inboundSubmitInput, submitInboundLead } from "@/modules/inbound/service";

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      await rateLimit(`public-inbound:${sha256(clientIp(request))}`, 20, 300);
      const { slug } = await params;
      const found = await getPublicFormBySlug(slug);
      if (!found) throw notFound("Inbound form");
      const body = await readJson(request, inboundSubmitInput.omit({ organizationId: true, formId: true }));
      const sub = await submitInboundLead(found.form.organizationId, {
        ...body,
        formId: found.form.id,
        serviceOfferingId: body.serviceOfferingId ?? found.form.serviceOfferingId ?? undefined,
        countryCode: body.countryCode ?? found.form.marketCode,
      });
      return json({ data: { accepted: true, status: sub.status, slaDueAt: sub.slaDueAt }, meta: { requestId } }, 201, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  });
}
