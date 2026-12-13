import { currentCorrelationId } from "./correlation";
import { env } from "./env";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level | "silent", number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const SENSITIVE = /pass|secret|token|api[-_]?key|authorization|cookie|body|email|phone|full[-_]?name|first[-_]?name|last[-_]?name/i;

const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]";
  if (typeof value === "string") {
    return value
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[key]")
      // UUIDs are identifiers, not phone numbers: a run of digits inside one must not be redacted, or audit references get corrupted.
      .split(UUID)
      .map((part) => (UUID_ONLY.test(part) ? part : part.replace(/\+?\d[\d ()-]{8,}\d/g, (m) => (/^\d{4}-\d{2}-\d{2}/.test(m) ? m : "[number]"))))
      .join("")
      .slice(0, 500);
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SENSITIVE.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  return value;
}

/** Logging must work even when configuration is invalid, so it is the one place that tolerates a failing env(). */
function settings(): { level: Level | "silent"; appEnv: string } {
  try {
    const e = env();
    return { level: e.LOG_LEVEL, appEnv: e.APP_ENV };
  } catch {
    const level = process.env.LOG_LEVEL;
    return { level: level && level in ORDER ? (level as Level | "silent") : "info", appEnv: process.env.VERCEL_ENV ?? process.env.APP_ENV ?? "unknown" };
  }
}

function write(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  const config = settings();
  if (ORDER[level] < ORDER[config.level]) return;
  const correlationId = currentCorrelationId();
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    env: config.appEnv,
    ...(correlationId ? { correlationId } : {}),
    message,
    ...(redact(fields) as Record<string, unknown>),
  });
  (level === "error" ? console.error : console.log)(line);
}

export const log = {
  debug: (m: string, f?: Record<string, unknown>) => write("debug", m, f),
  info: (m: string, f?: Record<string, unknown>) => write("info", m, f),
  warn: (m: string, f?: Record<string, unknown>) => write("warn", m, f),
  error: (m: string, f?: Record<string, unknown>) => write("error", m, f),
};
