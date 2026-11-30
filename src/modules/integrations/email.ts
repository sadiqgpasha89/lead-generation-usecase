import { env } from "@/lib/env";
import { sha256 } from "@/lib/crypto";

export type OutboundEmail = { idempotencyKey: string; from: string; to: string; subject: string; text: string; headers: Record<string, string> };

/** Contract for email providers. Only the outreach dispatcher may call `send`. */
export interface EmailProvider {
  readonly name: string;
  /** True when no message can leave the system. */
  readonly simulated: boolean;
  /** Must be idempotent for the same key. Throw PermanentError for rejections that must not be retried. */
  send(message: OutboundEmail): Promise<{ providerMessageId: string }>;
  /** Used to reconcile uncertain deliveries before any retry. */
  lookup(idempotencyKey: string): Promise<{ providerMessageId: string } | null>;
}

const sent = new Map<string, string>();
export const mockEmail: EmailProvider = {
  name: "mock",
  simulated: true,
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

let override: EmailProvider | undefined;
export const setEmailProvider = (p: EmailProvider | undefined): void => void (override = p);
export const emailProvider = (): EmailProvider => override ?? mockEmail;

/** Real (non-simulated) sending is only possible in production with the explicit environment switch. */
export const providerAllowed = (provider: EmailProvider): boolean => provider.simulated || (env().APP_ENV === "production" && env().OUTBOUND_ENABLED);
