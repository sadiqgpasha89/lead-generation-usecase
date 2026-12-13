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
  /** Marks a whole deployment (even Vercel production) as a public, fictional-data showcase. Forces simulated email. */
  DEMO_DEPLOYMENT: bool.default(false),
  LLM_PROVIDER: z.enum(["mock", "anthropic"]).default("mock"),
  ANTHROPIC_API_KEY: optional,
  LLM_MODEL: z.string().default("claude-opus-5-5"),
  LLM_DAILY_BUDGET_USD: z.coerce.number().nonnegative().default(5),
  EMAIL_PROVIDER: z.enum(["mock", "resend", "http_smtp"]).default("mock"),
  /** Sender for system notices such as security alerts. Required to send them with a real provider. */
  SYSTEM_EMAIL_FROM: z.string().email().optional().or(z.literal("").transform(() => undefined)),
  EMAIL_API_KEY: optional,
  EMAIL_API_URL: optional,
  OUTBOUND_ENABLED: bool.default(false),
  DATA_PROVIDER_URL: optional,
  DATA_PROVIDER_API_KEY: optional,
  HUBSPOT_ACCESS_TOKEN: optional,
  HUBSPOT_CLIENT_SECRET: optional,
  HUBSPOT_API_URL: z.url({ protocol: /^https$/ }).default("https://api.hubapi.com"),
  CRM_WEBHOOK_URL: optional,
  CRM_API_KEY: optional,
  CALENDAR_PROVIDER_URL: optional,
  CALENDAR_API_KEY: optional,
  WORKFLOW_MODE: z.enum(["durable", "inline", "await"]).default("durable"),
  CRON_SECRET: optional,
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
  if (raw.VERCEL_ENV === "production") raw.APP_ENV = "production";
  else if (raw.VERCEL_ENV === "preview") raw.APP_ENV = "preview";
  // Each preview deployment has its own address. Unless APP_URL is set explicitly, use this deployment's own https host
  // (Vercel supplies it, it is not user input) so sign-in, invitation links and origin checks match the page being used.
  if (raw.VERCEL_ENV === "preview" && !raw.APP_URL && /^[a-z0-9.-]+$/i.test(raw.VERCEL_URL ?? "")) raw.APP_URL = `https://${raw.VERCEL_URL}`;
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
  // Production never shows demo data unless the deployment is explicitly a showcase, and a showcase can never send real email.
  const showcase = v.DEMO_DEPLOYMENT && v.DEMO_MODE;
  return {
    ...v,
    AUTH_SECRET,
    SIGNING_SECRET,
    WEBHOOK_SECRET,
    DEMO_MODE: v.APP_ENV === "production" ? showcase : v.DEMO_MODE,
    ...(showcase ? { EMAIL_PROVIDER: "mock" as const, OUTBOUND_ENABLED: false } : {}),
  };
}

/** Names (never values) of variables a deployment still needs, or an empty list when configuration is valid. */
export function configurationProblems(source: Record<string, string | undefined> = process.env): string[] {
  try {
    parseEnv(source);
    return [];
  } catch (error) {
    const m = (error as Error).message.match(/: (.*)$/);
    return m?.[1] ? m[1].split(", ").filter(Boolean) : ["configuration"];
  }
}

let cached: Env | undefined;
export function env(): Env {
  return (cached ??= parseEnv(process.env));
}
