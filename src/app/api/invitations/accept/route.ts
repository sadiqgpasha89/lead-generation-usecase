import { sha256 } from "@/lib/crypto";
import { assertSameOrigin, clientIp, errorResponse, json, newRequestId, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { acceptInput, acceptInvitation } from "@/modules/admin/service";

export async function POST(request: Request) {
  const requestId = newRequestId();
  try {
    assertSameOrigin(request);
    await rateLimit(`invite:${sha256(clientIp(request))}`, 10, 300);
    return json({ data: await acceptInvitation(await readJson(request, acceptInput)), meta: { requestId } }, 201, requestId);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
