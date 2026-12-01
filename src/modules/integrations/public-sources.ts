import { z } from "zod";
import { AppError } from "@/lib/errors";
import { log } from "@/lib/logger";
import { withRetry } from "@/lib/resilience";
import { robotsPermits, safeGet } from "@/lib/safe-fetch";
import { normalizeDomain } from "@/modules/accounts/normalize";
import type { DirectoryEvidence } from "./demo-directory";
import { classifyHeadline, urlRef, getJson, greenhouseThrottle, namesCompany, safeTerm, sourceBreaker, Throttle, userAgent } from "./public-data";

/**
 * Two more keyless public sources, both about signals (never contacts):
 *  - Greenhouse public job boards: open roles a company has chosen to publish through its own board.
 *  - Company newsroom feeds: the RSS/Atom feed a company advertises on its own home page.
 * Every item keeps the URL it came from. Nothing is guessed: a job board is accepted only if its published name
 * matches the company, and a feed only if it is advertised by, and hosted on, the company's own site.
 */

const DAY = 86_400_000;
const daysSince = (d: Date | null, fallback: number): number => (d ? Math.max(0, Math.floor((Date.now() - d.getTime()) / DAY)) : fallback);

/* ───── Greenhouse ───── */
const GREENHOUSE_API = "https://boards-api.greenhouse.io/v1/boards";
const boardSchema = z.object({ name: z.string() });
const jobsSchema = z.object({ jobs: z.array(z.object({ id: z.number(), title: z.string(), absolute_url: z.string().optional(), updated_at: z.string().optional(), location: z.object({ name: z.string().optional() }).optional() })).default([]) });

export const greenhouseMeta = {
  id: "greenhouse", displayName: "Greenhouse public job boards (free)", simulated: false,
  capabilities: ["signal_detection", "account_research"] as const, costPerRecordUsd: 0, rateLimitPerMin: 60, defaultConfidence: 0.6,
};

/** Board tokens a company could plausibly use, derived only from its own name and domain. */
export function boardCandidates(domain: string, name: string): string[] {
  const label = domain.split(".")[0] ?? "";
  const fromName = safeTerm(name).toLowerCase().replace(/\b(limited|ltd|pvt|private|llc|inc|corp(oration)?|plc|company|co)\b/g, "").replace(/[^a-z0-9]+/g, "");
  return [...new Set([label.replace(/[^a-z0-9]/g, ""), fromName].filter((t) => t.length >= 3 && t.length <= 40))];
}

const TECH_ROLE = /\b(data|analytics?|business intelligence|machine learning|cloud|devops|engineer(ing)?|developer|architect)/i;
const COMMERCIAL_ROLE = /\b(sales|account (executive|manager)|marketing|recruit|customer success|support)\b/i;

export async function greenhouseJobs(domain: string, name: string): Promise<DirectoryEvidence[]> {
  for (const token of boardCandidates(domain, name)) {
    const board = boardSchema.safeParse(await getJson("greenhouse", `${GREENHOUSE_API}/${token}`, greenhouseThrottle, 2, true));
    // The board's own published name must match: a guessed token can belong to an unrelated company.
    if (!board.success || !namesCompany(board.data.name, name) && !namesCompany(name, board.data.name)) continue;
    const jobs = jobsSchema.parse(await getJson("greenhouse", `${GREENHOUSE_API}/${token}/jobs`, greenhouseThrottle, 2, true) ?? { jobs: [] }).jobs;
    if (!jobs.length) return [];
    const technical = jobs.filter((j) => TECH_ROLE.test(j.title) && !COMMERCIAL_ROLE.test(j.title));
    const newest = jobs.map((j) => (j.updated_at ? new Date(j.updated_at) : null)).filter((d): d is Date => d !== null && !Number.isNaN(d.getTime())).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const sample = technical.slice(0, 3).map((j) => j.title.replace(/\s+/g, " ").trim().slice(0, 80));
    const summary = `${board.data.name} publishes ${jobs.length} open role${jobs.length === 1 ? "" : "s"} on its Greenhouse job board${technical.length ? `, ${technical.length} technical or data-related${sample.length ? ` (for example: ${sample.join("; ")})` : ""}` : ""}.`;
    log.info("greenhouse jobs", { domain, jobs: jobs.length });
    return [{
      ref: `greenhouse:${token}`, kind: "hiring", sourceName: "Greenhouse job board", sourceUrl: `https://boards.greenhouse.io/${token}`,
      publishedDaysAgo: daysSince(newest, 14), summary: summary.slice(0, 400),
      // Open roles show hiring activity, not intent to buy anything: a person reviews it before it counts.
      confidence: technical.length ? 0.6 : 0.5, usageNote: "Public job board data via Greenhouse; counts change daily.",
    }];
  }
  return [];
}

/* ───── Company newsroom feeds ───── */
const FEED_TOKEN = "KANGrowthEngine";
const newsroomThrottle = new Throttle(1_000);
export const newsroomMeta = {
  id: "newsroom", displayName: "Company newsroom feeds (free)", simulated: false,
  capabilities: ["signal_detection", "account_research"] as const, costPerRecordUsd: 0, rateLimitPerMin: 30, defaultConfidence: 0.55,
};

const sameSite = (host: string, domain: string): boolean => {
  const h = normalizeDomain(host);
  return Boolean(h) && (h === domain || h!.endsWith(`.${domain}`));
};

/** Feed links the home page itself advertises via <link rel="alternate" type="application/rss+xml|atom+xml">. */
export function discoverFeedLinks(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\brel\s*=\s*["']?alternate\b/i.test(tag) || !/\btype\s*=\s*["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const raw = href?.[1] ?? href?.[2];
    if (!raw) continue;
    try {
      const u = new URL(decodeEntities(raw), baseUrl);
      if (u.protocol === "https:") out.push(u.toString());
    } catch { /* an unparsable href is ignored */ }
  }
  return [...new Set(out)].slice(0, 3);
}

function decodeEntities(s: string): string {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
const text = (s: string | undefined): string => decodeEntities((s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const inner = (block: string, tag: string): string | undefined => new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block)?.[1];

export type FeedItem = { title: string; url: string; date: Date | null };

/** Minimal RSS 2.0 / Atom reader. No entity expansion beyond the five XML entities, so there is no entity-bomb exposure. */
export function parseFeed(xml: string): FeedItem[] {
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  const items: FeedItem[] = [];
  for (const block of blocks.slice(0, 40)) {
    const title = text(inner(block, "title"));
    const atomLink = /<link\b[^>]*\bhref\s*=\s*"([^"]+)"[^>]*>/i.exec(block)?.[1];
    const url = decodeEntities(atomLink ?? text(inner(block, "link")));
    const when = text(inner(block, "pubDate") ?? inner(block, "published") ?? inner(block, "updated") ?? inner(block, "dc:date"));
    const date = when && !Number.isNaN(Date.parse(when)) ? new Date(when) : null;
    if (title && /^https:\/\//.test(url)) items.push({ title, url, date });
  }
  return items;
}

async function fetchAllowed(url: string, domain: string, accept: string): Promise<{ body: string; url: string } | null> {
  const u = new URL(url);
  if (!(await robotsPermits(u.hostname, `${u.pathname}${u.search}`, userAgent(), FEED_TOKEN))) return null;
  let r;
  try {
    r = await newsroomThrottle.run(() => safeGet(url, { userAgent: userAgent(), accept, maxBytes: 1_500_000, timeoutMs: 10_000, allowRedirectHost: (h) => sameSite(h, domain) }));
  } catch (e) {
    // Refused by the address guard, an invalid redirect, or a name that does not exist: the source has nothing for this company.
    const code = (e as { code?: string }).code;
    if (code === "EBLOCKED" || code === "ENOTFOUND" || code === "VALIDATION_ERROR" || code === "ECONNREFUSED") return null;
    throw e;
  }
  if (r.status >= 500) throw new AppError("PROVIDER_UNAVAILABLE", `newsroom host returned HTTP ${r.status}`);
  return r.status >= 200 && r.status < 300 ? { body: r.body, url: r.url } : null;
}

export async function newsroomItems(domain: string, name: string, maxAgeDays = 120): Promise<DirectoryEvidence[]> {
  const host = normalizeDomain(domain);
  if (!host) return [];
  return sourceBreaker("newsroom").run(() => withRetry(async () => {
    let home: { body: string; url: string } | null = null;
    for (const start of [`https://${host}/`, `https://www.${host}/`]) {
      home = await fetchAllowed(start, host, "text/html");
      if (home) break;
    }
    if (!home) return [];
    const evidence: DirectoryEvidence[] = [];
    for (const feedUrl of discoverFeedLinks(home.body, home.url)) {
      // The feed must live on the company's own site: a feed on a third-party host says nothing verifiable about the company.
      if (!sameSite(new URL(feedUrl).hostname, host)) continue;
      const feed = await fetchAllowed(feedUrl, host, "application/rss+xml, application/atom+xml, application/xml;q=0.9");
      if (!feed) continue;
      for (const item of parseFeed(feed.body)) {
        const age = daysSince(item.date, Number.POSITIVE_INFINITY);
        if (age > maxAgeDays || !sameSite(new URL(item.url).hostname, host)) continue;
        const kind = classifyHeadline(item.title);
        evidence.push({
          ref: `newsroom:${urlRef(item.url)}`, kind, sourceName: `${name} newsroom`, sourceUrl: item.url,
          publishedDaysAgo: age, summary: item.title.slice(0, 300),
          // The company's own announcement is firsthand, but the title alone does not prove the initiative: a person reviews it.
          confidence: kind === "news" ? 0.45 : 0.55, usageNote: "Published by the company on its own site; read the source before relying on it.",
        });
      }
      if (evidence.length) break;
    }
    const seen = new Set<string>();
    const unique = evidence.filter((e) => (seen.has(e.sourceUrl) ? false : (seen.add(e.sourceUrl), true))).sort((a, b) => a.publishedDaysAgo - b.publishedDaysAgo).slice(0, 8);
    log.info("newsroom items", { domain: host, found: unique.length });
    return unique;
  }, { attempts: 2, baseMs: 2_000, maxMs: 6_000 }));
}
