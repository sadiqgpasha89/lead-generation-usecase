import { sha256 } from "@/lib/crypto";
import { clientIp, errorResponse, json, newRequestId } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { unsubscribe } from "@/modules/outreach/unsubscribe";

/** One-click unsubscribe (RFC 8058). The signed token is the credential; GET never changes state. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const requestId = newRequestId();
  try {
    await rateLimit(`unsub:${sha256(clientIp(request))}`, 30, 60);
    await unsubscribe((await params).token);
    return json({ data: { unsubscribed: true }, meta: { requestId } }, 200, requestId);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
