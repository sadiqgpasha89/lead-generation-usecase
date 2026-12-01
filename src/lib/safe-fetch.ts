import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { AppError } from "@/lib/errors";

/**
 * Fetching a page from a host that came from stored account data is a server-side request forgery risk.
 * This client only speaks HTTPS on port 443, refuses IP literals, resolves the name itself and refuses the
 * request if ANY resolved address is private, loopback, link-local or otherwise non-public. The checked address
 * is the one connected to (no second lookup), responses are size- and time-bounded, and redirects stay on the same site.
 */

export function isPublicIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split(".").map(Number) as [number, number, number];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && c === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPublicIp(mapped[1]!);
    if (v === "::" || v === "::1") return false;
    if (/^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff")) return false;
    return true;
  }
  return false;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** DNS lookup that fails closed: one non-public answer rejects the whole name. */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    if (!addresses.length || addresses.some((a) => !isPublicIp(a.address))) {
      return callback(Object.assign(new Error(`Blocked: ${hostname} does not resolve to a public address`), { code: "EBLOCKED" }) as NodeJS.ErrnoException, "", 4);
    }
    if (options.all) return callback(null, addresses);
    const first = addresses[0]!;
    return callback(null, first.address, first.family);
  });
}

export type SafeResponse = { status: number; url: string; contentType: string; body: string };

export type SafeGetOptions = {
  userAgent: string;
  accept?: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** A redirect is followed only if its host satisfies this check (default: same host). */
  allowRedirectHost?: (host: string) => boolean;
};

function assertSafeUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid URL");
  }
  if (u.protocol !== "https:") throw new AppError("VALIDATION_ERROR", "Only https URLs are fetched");
  if (u.port && u.port !== "443") throw new AppError("VALIDATION_ERROR", "Only the default https port is allowed");
  if (u.username || u.password) throw new AppError("VALIDATION_ERROR", "Credentials in URLs are not allowed");
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, "")) || !u.hostname.includes(".") || u.hostname.endsWith(".local") || u.hostname.endsWith(".internal") || u.hostname === "localhost") {
    throw new AppError("VALIDATION_ERROR", "Only public host names are fetched");
  }
  return u;
}

export async function safeGet(rawUrl: string, opts: SafeGetOptions): Promise<SafeResponse> {
  const maxBytes = opts.maxBytes ?? 1_000_000;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxRedirects = opts.maxRedirects ?? 3;
  let url = assertSafeUrl(rawUrl);
  const origin = url.hostname;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const result = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
      const req = https.get(url, {
        lookup: guardedLookup as unknown as net.LookupFunction,
        headers: { "user-agent": opts.userAgent, accept: opts.accept ?? "*/*", "accept-encoding": "identity" },
        timeout: timeoutMs,
      }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new AppError("PROVIDER_UNAVAILABLE", "Response too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      });
      req.on("timeout", () => req.destroy(new AppError("PROVIDER_UNAVAILABLE", "Request timed out")));
      req.on("error", reject);
    });
    if (result.status >= 300 && result.status < 400 && result.headers.location) {
      const next = assertSafeUrl(new URL(String(result.headers.location), url).toString());
      const ok = opts.allowRedirectHost ? opts.allowRedirectHost(next.hostname) : next.hostname === origin;
      if (!ok) throw new AppError("PROVIDER_UNAVAILABLE", "Redirected to a different site");
      url = next;
      continue;
    }
    return { status: result.status, url: url.toString(), contentType: String(result.headers["content-type"] ?? ""), body: result.body };
  }
  throw new AppError("PROVIDER_UNAVAILABLE", "Too many redirects");
}

/* ───── robots.txt ───── */
type Rule = { allow: boolean; path: string };
const robotsCache = new Map<string, { at: number; rules: Rule[] | "deny" }>();
const ROBOTS_TTL = 3_600_000;

/** Rules of the group for our token (if any), else the "*" group. Longest matching path wins; Allow wins ties. */
export function parseRobots(text: string, token: string): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      lastWasAgent = false;
      if (value) current.rules.push({ allow: key === "allow", path: value });
    } else lastWasAgent = false;
  }
  const t = token.toLowerCase();
  return (groups.find((g) => g.agents.includes(t)) ?? groups.find((g) => g.agents.includes("*")))?.rules ?? [];
}

function pathMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
}

export function robotsAllows(rules: Rule[], path: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) {
    if (!pathMatches(r.path, path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

/** True when robots.txt permits the path. A missing robots.txt (4xx) permits; an unreachable one (5xx, errors) does not. */
export async function robotsPermits(host: string, path: string, userAgent: string, token: string): Promise<boolean> {
  const cached = robotsCache.get(host);
  let entry = cached && Date.now() - cached.at < ROBOTS_TTL ? cached : undefined;
  if (!entry) {
    let rules: Rule[] | "deny";
    try {
      const r = await safeGet(`https://${host}/robots.txt`, { userAgent, accept: "text/plain", maxBytes: 200_000, timeoutMs: 6_000 });
      rules = r.status >= 500 ? "deny" : r.status >= 400 ? [] : parseRobots(r.body, token);
    } catch {
      rules = "deny";
    }
    entry = { at: Date.now(), rules };
    robotsCache.set(host, entry);
  }
  return entry.rules === "deny" ? false : robotsAllows(entry.rules, path);
}

export const clearRobotsCache = (): void => robotsCache.clear();
