import { ZodError, type z } from "zod";
import { AppError, invalid } from "./errors";
import { randomToken } from "./crypto";
import { log } from "./logger";

export const MAX_BODY_BYTES = 1_100_000;
export const newRequestId = (): string => `req_${randomToken(12)}`;

export const json = (body: unknown, status = 200, requestId?: string): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...(requestId ? { "x-request-id": requestId } : {}) } });

export function errorResponse(error: unknown, requestId: string): Response {
  let app: AppError;
  if (error instanceof AppError) app = error;
  else if (error instanceof ZodError) app = new AppError("VALIDATION_ERROR", "Request could not be processed.", error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`));
  else {
    app = new AppError("INTERNAL", "Something went wrong. Quote the request id when reporting it.");
    const e = error as { name?: string; code?: string };
    log.error("unhandled request error", { requestId, errorName: e?.name, errorCode: e?.code });
  }
  return json({ error: { code: app.code, message: app.message, details: app.details, requestId } }, app.status, requestId);
}

export async function readText(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", "Request body is too large.");
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", "Request body is too large.");
  return text;
}

export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw invalid("Send JSON with a Content-Type of application/json.");
  const text = await readText(request);
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw invalid("Body is not valid JSON.");
  }
  return schema.parse(body);
}

/** CSRF defence for cookie-authenticated mutations: the browser-supplied Origin must match the host being called. */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  let originHost: string | null = null;
  try {
    originHost = origin ? new URL(origin).host : null;
  } catch {
    originHost = null;
  }
  if (!originHost || originHost !== host) throw new AppError("FORBIDDEN", "Cross-origin request rejected.");
}

export const clientIp = (request: Request): string => request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
