import { AsyncLocalStorage } from "node:async_hooks";
import { randomToken } from "./crypto";

const store = globalThis as unknown as { __kanCorr?: AsyncLocalStorage<{ correlationId: string }> };
const storage = (store.__kanCorr ??= new AsyncLocalStorage<{ correlationId: string }>());

export function currentCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

export function normalizeCorrelationId(candidate: string | null | undefined): string {
  const trimmed = candidate?.trim();
  if (trimmed && /^[A-Za-z0-9_-]{8,64}$/.test(trimmed)) return trimmed;
  return `req_${randomToken(12)}`;
}

export function withCorrelation<T>(correlationId: string, fn: () => Promise<T>): Promise<T> {
  return storage.run({ correlationId }, fn);
}
