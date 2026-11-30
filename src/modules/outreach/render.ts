import { hmac, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";

export function unsubscribeToken(organizationId: string, messageId: string): string {
  const body = Buffer.from(`${organizationId}:${messageId}`).toString("base64url");
  return `${body}.${hmac(env().SIGNING_SECRET, `unsubscribe:${body}`)}`;
}

export function readUnsubscribeToken(token: string): { organizationId: string; messageId: string } | null {
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined || !safeEqual(signature, hmac(env().SIGNING_SECRET, `unsubscribe:${body}`))) return null;
  const [organizationId, messageId] = Buffer.from(body, "base64url").toString().split(":");
  return organizationId && messageId ? { organizationId, messageId } : null;
}

export function render(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`Unresolved placeholder ${key}`);
    return value;
  });
}
