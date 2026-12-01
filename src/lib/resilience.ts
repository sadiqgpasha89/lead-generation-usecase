import { AppError } from "./errors";

export class PermanentError extends Error {}

export type RetryOptions = { attempts?: number; baseMs?: number; maxMs?: number; sleep?: (ms: number) => Promise<void>; random?: () => number };

/** Bounded exponential backoff with full jitter. PermanentError and policy errors are never retried. */
export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { attempts = 3, baseMs = 200, maxMs = 5_000, random = Math.random } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const permanent = error instanceof PermanentError || (error instanceof AppError && error.code !== "PROVIDER_UNAVAILABLE");
      if (permanent || attempt >= attempts) throw error;
      await sleep(Math.floor(random() * Math.min(maxMs, baseMs * 2 ** (attempt - 1))));
    }
  }
}

/**
 * Per-instance circuit breaker. Serverless instances do not share this state;
 * the durable stop control is the database-backed kill switch.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  constructor(
    private readonly name: string,
    private readonly threshold = 5,
    private readonly cooldownMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): "closed" | "open" | "half_open" {
    if (this.openedAt === null) return "closed";
    return this.now() - this.openedAt >= this.cooldownMs ? "half_open" : "open";
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === "open") throw new AppError("PROVIDER_UNAVAILABLE", `${this.name} is temporarily unavailable.`);
    try {
      const result = await fn();
      this.failures = 0;
      this.openedAt = null;
      return result;
    } catch (error) {
      // A permanent rejection (bad recipient, invalid request) says nothing about provider health; counting it would let
      // a handful of invalid addresses open the breaker and block every other send.
      if (error instanceof PermanentError) {
        this.failures = 0;
        throw error;
      }
      if (++this.failures >= this.threshold) this.openedAt = this.now();
      throw error;
    }
  }
}
