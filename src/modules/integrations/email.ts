import { env } from "@/lib/env";
import { sha256 } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { CircuitBreaker, PermanentError, withRetry } from "@/lib/resilience";

export type OutboundEmail = { idempotencyKey: string; from: string; to: string; subject: string; text: string; headers: Record<string, string> };

/** Contract for email providers. Only the outreach dispatcher may call `send`. */
export interface EmailProvider {
  readonly name: string;
  /** True when no message can leave the system. */
  readonly simulated: boolean;
  /**
   * True only when a repeated send with the same idempotency key is guaranteed not to produce a second message
   * (for example the provider honours an Idempotency-Key header, or lookup() can confirm). When false, an uncertain
   * delivery is never re-sent automatically: it goes to a person.
   */
  readonly idempotentRetry: boolean;
  /** Must be idempotent for the same key. Throw PermanentError for rejections that must not be retried. */
  send(message: OutboundEmail): Promise<{ providerMessageId: string }>;
  /** Used to reconcile uncertain deliveries before any retry. */
  lookup(idempotencyKey: string): Promise<{ providerMessageId: string } | null>;
}

const sent = new Map<string, string>();
export const mockEmail: EmailProvider = {
  name: "mock",
  simulated: true,
  idempotentRetry: true,
  async send(message) {
    const providerMessageId = `mock_${sha256(message.idempotencyKey).slice(0, 24)}`;
    sent.set(message.idempotencyKey, providerMessageId);
    return { providerMessageId };
  },
  async lookup(key) {
    const providerMessageId = sent.get(key);
    return providerMessageId ? { providerMessageId } : null;
  },
};

const breaker = new CircuitBreaker("Email provider");

function httpEmailProvider(kind: "resend" | "http_smtp"): EmailProvider {
  const e = env();
  const url = kind === "resend" ? (e.EMAIL_API_URL ?? "https://api.resend.com/emails") : e.EMAIL_API_URL;
  const apiKey = e.EMAIL_API_KEY;
  return {
    name: kind,
    simulated: false,
    // Resend documents Idempotency-Key support. A generic HTTP gateway makes no such promise, so it must not be assumed.
    idempotentRetry: kind === "resend",
    async send(message) {
      if (!url || !apiKey) throw new AppError("PROVIDER_UNAVAILABLE", `Missing EMAIL_API_URL or EMAIL_API_KEY for ${kind}.`);
      const res = await breaker.run(() => withRetry(async () => {
        const r = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
            "idempotency-key": message.idempotencyKey,
          },
          body: JSON.stringify({
            from: message.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            headers: message.headers,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (r.status >= 400 && r.status < 500 && r.status !== 429) {
          throw new PermanentError(`Provider rejected message with HTTP ${r.status}`);
        }
        if (!r.ok) throw new AppError("PROVIDER_UNAVAILABLE", `Provider returned HTTP ${r.status}`);
        return r.json() as Promise<{ id?: string; providerMessageId?: string }>;
      }));
      return { providerMessageId: res.providerMessageId ?? res.id ?? `${kind}_${sha256(message.idempotencyKey).slice(0, 20)}` };
    },
    async lookup() {
      // HTTP providers rely on idempotency-key header on retry or webhook reconciliation.
      return null;
    },
  };
}

let override: EmailProvider | undefined;
export const setEmailProvider = (p: EmailProvider | undefined): void => void (override = p);
export const emailProvider = (): EmailProvider => {
  if (override) return override;
  const kind = env().EMAIL_PROVIDER;
  return kind === "mock" ? mockEmail : httpEmailProvider(kind);
};

/** Real (non-simulated) sending is only possible in production with the explicit environment switch. */
export const providerAllowed = (provider: EmailProvider): boolean => provider.simulated || (env().APP_ENV === "production" && env().OUTBOUND_ENABLED);
