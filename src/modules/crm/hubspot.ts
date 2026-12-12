import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError, invalid } from "@/lib/errors";
import { CircuitBreaker, PermanentError, withRetry } from "@/lib/resilience";

/**
 * Minimal HubSpot CRM client (companies only). Endpoints and shapes follow HubSpot's published docs
 * (/crm/v3/objects/companies, /search, /crm/v3/properties/companies) as read on 2026-12-12. It has been exercised
 * only against recorded response shapes in tests, never against a live portal. Verify in a HubSpot sandbox first.
 * Responses are validated; unknown fields are ignored; tokens are never logged or echoed in errors.
 */
export const COMPANY_PROPERTIES = ["name", "domain", "industry", "lifecyclestage", "hubspot_owner_id", "hs_lastmodifieddate", "notes_last_contacted"] as const;
/** Custom properties this app writes. The customer creates them in HubSpot; the connector never changes the portal schema. */
export const OWNED_PROPERTIES = ["kan_fit_score", "kan_top_signal"] as const;

const props = z.record(z.string(), z.string().nullable().optional());
const companySchema = z.object({ id: z.string().min(1), properties: props });
const searchSchema = z.object({ total: z.number().optional(), results: z.array(companySchema) });
const propertyListSchema = z.object({ results: z.array(z.object({ name: z.string() })) });

export type HubSpotCompany = z.infer<typeof companySchema>;
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

let fetchOverride: FetchLike | undefined;
/** Test seam: replace the network. */
export const setHubSpotFetch = (f: FetchLike | undefined): void => void (fetchOverride = f);

const breaker = new CircuitBreaker("HubSpot");

export const hubspotConfigured = (): boolean => Boolean(env().HUBSPOT_ACCESS_TOKEN);
/** Stable, non-reversible identifier of the configured credential. */
export const credentialFingerprint = (): string => {
  const token = env().HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new AppError("PROVIDER_UNAVAILABLE", "HubSpot is not configured. Set HUBSPOT_ACCESS_TOKEN.");
  return sha256(`hubspot:${token}`).slice(0, 24);
};

async function call<T>(method: "GET" | "POST" | "PATCH", path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  const token = env().HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new AppError("PROVIDER_UNAVAILABLE", "HubSpot is not configured. Set HUBSPOT_ACCESS_TOKEN.");
  const doFetch = fetchOverride ?? ((u: string, i: RequestInit) => fetch(u, i));
  const json = await breaker.run(() => withRetry(async () => {
    const res = await doFetch(`${env().HUBSPOT_API_URL.replace(/\/$/, "")}${path}`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) throw new PermanentError("HubSpot rejected the access token or its scopes.");
    if (res.status === 429 || res.status >= 500) throw new AppError("PROVIDER_UNAVAILABLE", `HubSpot returned HTTP ${res.status}.`);
    if (!res.ok) throw new PermanentError(`HubSpot rejected the request (HTTP ${res.status}).`);
    return res.json() as Promise<unknown>;
  }, { attempts: 3, baseMs: 400, maxMs: 4_000 }));
  return schema.parse(json);
}

/** Maps client failures to stable app errors without leaking provider bodies. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof PermanentError) throw new AppError("PROVIDER_UNAVAILABLE", error.message);
    if (error instanceof z.ZodError) throw new AppError("INVALID_OUTPUT", "HubSpot returned an unexpected response shape.");
    throw error;
  }
}

export const hubspot = {
  /** Cheap authenticated call used to verify the token. */
  ping: () => guarded(() => call("GET", "/crm/v3/objects/companies?limit=1", z.object({ results: z.array(z.unknown()) }))),
  async findCompanyByDomain(domain: string): Promise<{ company: HubSpotCompany | null; ambiguous: boolean }> {
    const r = await guarded(() => call("POST", "/crm/v3/objects/companies/search", searchSchema, {
      filterGroups: [{ filters: [{ propertyName: "domain", operator: "EQ", value: domain }] }], properties: [...COMPANY_PROPERTIES, ...OWNED_PROPERTIES], limit: 2,
    }));
    return { company: r.results[0] ?? null, ambiguous: r.results.length > 1 };
  },
  getCompany: (id: string) => guarded(() => call("GET", `/crm/v3/objects/companies/${encodeURIComponent(id)}?properties=${[...COMPANY_PROPERTIES, ...OWNED_PROPERTIES].join(",")}`, companySchema)),
  createCompany: (properties: Record<string, string>) => guarded(() => call("POST", "/crm/v3/objects/companies", companySchema, { properties })),
  updateCompany: (id: string, properties: Record<string, string>) => guarded(() => call("PATCH", `/crm/v3/objects/companies/${encodeURIComponent(id)}`, companySchema, { properties })),
  async missingOwnedProperties(): Promise<string[]> {
    const r = await guarded(() => call("GET", "/crm/v3/properties/companies", propertyListSchema));
    const have = new Set(r.results.map((p) => p.name));
    return OWNED_PROPERTIES.filter((p) => !have.has(p));
  },
};

/* ───── webhook signature (v3) ───── */
export const SIGNATURE_MAX_AGE_MS = 300_000;
const DECODE = /%(3A|2F|3F|40|21|24|27|28|29|2A|2C|3B)/gi;

/** Verifies X-HubSpot-Signature-v3: HMAC-SHA256(secret, method + uri + body + timestamp), base64, timestamp no older than 5 minutes. */
export function verifyHubSpotSignature(input: { method: string; url: string; body: string; timestamp: string | null; signature: string | null }, now = Date.now()): void {
  const secret = env().HUBSPOT_CLIENT_SECRET;
  if (!secret) throw new AppError("PROVIDER_UNAVAILABLE", "HubSpot webhooks are not configured.");
  const ts = Number(input.timestamp);
  if (!input.signature || !input.timestamp || !Number.isFinite(ts)) throw new AppError("INVALID_SIGNATURE", "Missing webhook signature.");
  if (Math.abs(now - ts) > SIGNATURE_MAX_AGE_MS) throw new AppError("INVALID_SIGNATURE", "Webhook timestamp is too old.");
  const uri = input.url.split("#")[0]!.replace(DECODE, (m) => decodeURIComponent(m));
  const expected = createHmac("sha256", secret).update(`${input.method.toUpperCase()}${uri}${input.body}${input.timestamp}`, "utf8").digest("base64");
  const a = Buffer.from(expected), b = Buffer.from(input.signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError("INVALID_SIGNATURE", "Webhook signature does not match.");
}

export const hubspotWebhookEvent = z.object({
  eventId: z.union([z.number(), z.string()]).transform(String), subscriptionType: z.string(), objectId: z.union([z.number(), z.string()]).transform(String),
  propertyName: z.string().optional(), occurredAt: z.number().optional(),
});
export const hubspotWebhookBody = z.array(hubspotWebhookEvent).max(100);

export const requireDomain = (domain: string | null): string => {
  if (!domain) throw invalid("This account has no domain, so it cannot be matched in HubSpot.");
  return domain.toLowerCase();
};
