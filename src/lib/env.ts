import { z } from "zod";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const optional = z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined));

const schema = z.object({
  APP_ENV: z.enum(["local", "test", "preview", "staging", "production"]).default("local"),
  APP_URL: z.url().default("http://localhost:3000"),
  DATABASE_URL: optional,
  PGLITE_DIR: z.string().default(".data/pglite"),
  AUTH_SECRET: optional,
  SIGNING_SECRET: optional,
  WEBHOOK_SECRET: optional,
  DEMO_MODE: bool.default(false),
  LLM_PROVIDER: z.enum(["mock", "anthropic"]).default("mock"),
  ANTHROPIC_API_KEY: optional,
  LLM_MODEL: z.string().default("claude-opus-5-5"),
  LLM_DAILY_BUDGET_USD: z.coerce.number().nonnegative().default(5),
  EMAIL_PROVIDER: z.enum(["mock", "resend", "http_smtp"]).default("mock"),
  EMAIL_API_KEY: optional,
  EMAIL_API_URL: optional,
  OUTBOUND_ENABLED: bool.default(false),
  DATA_PROVIDER_URL: optional,
  DATA_PROVIDER_API_KEY: optional,
  CRM_WEBHOOK_URL: optional,
  CRM_API_KEY: optional,
  CALENDAR_PROVIDER_URL: optional,
  CALENDAR_API_KEY: optional,
  WORKFLOW_MODE: z.enum(["durable", "inline", "await"]).default("durable"),
  /** Comma-separated free public data sources to enable: wikidata, gdelt, greenhouse, newsroom. */
  PUBLIC_DATA_SOURCES: optional,
  /** Optional contact URL or address that public APIs may ask for in the User-Agent. Never defaulted from user data. */
  PUBLIC_DATA_CONTACT: optional,
  CRON_SECRET: optional,
  /** Signing secret ("whsec_...") of the Resend webhook endpoint. */
  RESEND_WEBHOOK_SECRET: optional,
  /** Comma-separated emails of platform operators. Only they may manage platform-wide (cross-tenant) suppressions. */
  PLATFORM_ADMIN_EMAILS: optional,
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),
});

export type Env = Omit<z.infer<typeof schema>, "AUTH_SECRET" | "SIGNING_SECRET" | "WEBHOOK_SECRET"> & {
  AUTH_SECRET: string;
  SIGNING_SECRET: string;
  WEBHOOK_SECRET: string;
};

/** Parses and validates configuration. Error messages name variables, never values. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const raw = { ...source };
  // On Vercel the public address is known from the platform; an explicit APP_URL always wins.
  if (!raw.APP_URL) {
    const host = raw.VERCEL_ENV === "production" ? raw.VERCEL_PROJECT_PRODUCTION_URL : (raw.VERCEL_BRANCH_URL ?? raw.VERCEL_URL);
    if (host) raw.APP_URL = `https://${host}`;
  }
  if (raw.VERCEL_ENV === "production") raw.APP_ENV = "production";
  else if (raw.VERCEL_ENV === "preview") raw.APP_ENV = "preview";
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  const v = parsed.data;
  const deployed = v.APP_ENV === "preview" || v.APP_ENV === "staging" || v.APP_ENV === "production";
  const missing: string[] = [];
  const secret = (name: "AUTH_SECRET" | "SIGNING_SECRET" | "WEBHOOK_SECRET"): string => {
    const value = v[name];
    if (value && value.length >= 32) return value;
    if (v.APP_ENV === "test") return `test-only-${name}-`.padEnd(40, "x");
    missing.push(name);
    return "";
  };
  const AUTH_SECRET = secret("AUTH_SECRET");
  const SIGNING_SECRET = secret("SIGNING_SECRET");
  const WEBHOOK_SECRET = secret("WEBHOOK_SECRET");
  if (deployed && !v.DATABASE_URL) missing.push("DATABASE_URL");
  if (v.CRON_SECRET && v.CRON_SECRET.length < 16) missing.push("CRON_SECRET");
  if (v.LLM_PROVIDER === "anthropic" && !v.ANTHROPIC_API_KEY) missing.push("ANTHROPIC_API_KEY");
  if (missing.length) throw new Error(`Missing or too-short environment variables: ${missing.join(", ")}`);
  return {
    ...v,
    AUTH_SECRET,
    SIGNING_SECRET,
    WEBHOOK_SECRET,
    DEMO_MODE: v.APP_ENV === "production" ? false : v.DEMO_MODE,
  };
}

let cached: Env | undefined;
export function env(): Env {
  return (cached ??= parseEnv(process.env));
}
