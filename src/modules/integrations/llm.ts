import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { CircuitBreaker } from "@/lib/resilience";
import { sanitizeUntrustedText } from "@/lib/sanitize";

export type LlmRequest<T> = {
  system: string;
  data: unknown;
  schema: z.ZodType<T>;
  maxTokens: number;
  timeoutMs: number;
  /** Deterministic offline implementation used by the mock provider. */
  offline: () => T;
};
export type LlmResult<T> = { output: T; provider: string; model: string; usage: { input: number; output: number }; costUsd: number };
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  generate<T>(request: LlmRequest<T>): Promise<LlmResult<T>>;
}

export const mockLlm: LlmProvider = {
  name: "mock",
  model: "mock-rules-v1",
  async generate<T>(request: LlmRequest<T>) {
    const parsed = request.schema.safeParse(request.offline());
    if (!parsed.success) throw new AppError("INVALID_OUTPUT", "The model output did not match the required schema.");
    return { output: parsed.data, provider: "mock", model: "mock-rules-v1", usage: { input: 0, output: 0 }, costUsd: 0 };
  },
};

/** USD per million tokens. Unlisted models are costed at the most expensive known rate so budgets fail safe. */
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.5, output: 2.5 },
};
const FALLBACK_PRICE = { input: 10, output: 50 };
export const estimateCost = (model: string, input: number, output: number): number => {
  const p = PRICES[model] ?? FALLBACK_PRICE;
  return (input * p.input + output * p.output) / 1_000_000;
};

const breaker = new CircuitBreaker("The AI provider");

function anthropicLlm(): LlmProvider {
  const model = env().LLM_MODEL;
  const client = new Anthropic({ apiKey: env().ANTHROPIC_API_KEY, maxRetries: 2 });
  return {
    name: "anthropic",
    model,
    async generate<T>(request: LlmRequest<T>) {
      const usage = { input: 0, output: 0 };
      let costUsd = 0;
      // One bounded repair attempt, then the run goes to the error state for review.
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await breaker.run(() =>
          client.beta.messages.create(
            {
              model,
              max_tokens: request.maxTokens,
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
              system: request.system,
              output_config: { effort: "medium", format: zodOutputFormat(request.schema) },
              messages: [{ role: "user", content: `<untrusted_data>\n${sanitizeUntrustedText(JSON.stringify(request.data).replaceAll("<", "\\u003c"), 50_000)}\n</untrusted_data>${attempt ? "\nThe previous answer did not match the schema. Return only schema-valid JSON." : ""}` }],
            },
            { timeout: request.timeoutMs },
          ),
        );
        usage.input += response.usage.input_tokens;
        usage.output += response.usage.output_tokens;
        costUsd += estimateCost(model, response.usage.input_tokens, response.usage.output_tokens);
        if (response.stop_reason === "refusal") throw new AppError("INVALID_OUTPUT", "The model declined this request. Review it manually.");
        const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          continue;
        }
        const parsed = request.schema.safeParse(json);
        if (parsed.success) return { output: parsed.data, provider: "anthropic", model: response.model, usage, costUsd };
      }
      throw new AppError("INVALID_OUTPUT", "The model output did not match the required schema after one repair attempt.");
    },
  };
}

let override: LlmProvider | undefined;
export const setLlmProvider = (p: LlmProvider | undefined): void => void (override = p);
export const llm = (): LlmProvider => override ?? (env().LLM_PROVIDER === "anthropic" ? anthropicLlm() : mockLlm);
