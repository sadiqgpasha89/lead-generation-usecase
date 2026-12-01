import { createHash } from "node:crypto";
import { z } from "zod";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { log } from "@/lib/logger";
import { CircuitBreaker, withRetry } from "@/lib/resilience";
import { normalizeDomain } from "@/modules/accounts/normalize";
import type { DirectoryCompany, DirectoryEvidence } from "./demo-directory";

/**
 * Free public data sources that need no vendor contract:
 *  - Wikidata (CC0): company identity, website, country, industry and headcount where editors have recorded them.
 *  - GDELT: headline metadata (title, URL, publisher, date) of news about a company.
 * Coverage is partial and uneven, values can be out of date, and neither source knows people or email addresses.
 * Everything returned carries its source URL and retrieval/modified date; nothing is inferred.
 */

export const PUBLIC_SOURCES = ["wikidata", "gdelt", "greenhouse", "newsroom"] as const;
export type PublicSource = (typeof PUBLIC_SOURCES)[number];
export const enabledPublicSources = (): PublicSource[] =>
  (env().PUBLIC_DATA_SOURCES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s): s is PublicSource => (PUBLIC_SOURCES as readonly string[]).includes(s));

export const userAgent = (): string => `KANGrowthEngine/0.1 (self-hosted public-data client${env().PUBLIC_DATA_CONTACT ? `; ${env().PUBLIC_DATA_CONTACT}` : ""})`;
const DAY = 86_400_000;
/** Stable, collision-resistant id for a URL (a truncated URL prefix is shared by every page of one site). */
export const urlRef = (url: string): string => createHash("sha256").update(url).digest("hex").slice(0, 24);
const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
const GDELT_API = "https://api.gdeltproject.org/api/v2/doc/doc";

/** ISO 3166-1 alpha-2 to the Wikidata item of the country. Markets outside this list are skipped, not guessed. */
export const COUNTRY_ITEMS: Record<string, string> = { IN: "Q668", AE: "Q878", SA: "Q851", GB: "Q145", US: "Q30", SG: "Q334", DE: "Q183", FR: "Q142", AU: "Q408", CA: "Q16", QA: "Q846", KW: "Q817", BH: "Q398", OM: "Q842" };
const COUNTRY_NAMES: Record<string, string> = { IN: "India", AE: "United Arab Emirates", SA: "Saudi Arabia", GB: "United Kingdom", US: "United States", SG: "Singapore", DE: "Germany", FR: "France", AU: "Australia", CA: "Canada", QA: "Qatar", KW: "Kuwait", BH: "Bahrain", OM: "Oman" };

export function employeeBand(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return "";
  if (n <= 50) return "1-50";
  if (n <= 200) return "51-200";
  if (n <= 500) return "201-500";
  if (n <= 1000) return "501-1000";
  if (n <= 5000) return "1001-5000";
  if (n <= 10000) return "5001-10000";
  return "10001+";
}

const BAND_ORDER = ["1-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"];
/** An unknown headcount is kept (and flagged as missing) rather than silently excluded. */
export const bandMatches = (band: string, wanted: string[] | undefined): boolean => !wanted?.length || !band || wanted.some((w) => w === band || (BAND_ORDER.includes(w) && BAND_ORDER.indexOf(w) === BAND_ORDER.indexOf(band)));

/** Plain words only: user text is placed inside a search expression, so everything else is stripped. */
export const safeTerm = (s: string): string => s.replace(/[^\p{L}\p{N} &-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);

/** Serialises calls so a source's published rate limit is respected even when many accounts are researched at once. */
class Throttle {
  private last = 0;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly minGapMs: number) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      const wait = this.last + this.minGapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await fn();
      } finally {
        this.last = Date.now();
      }
    });
    this.chain = next.catch(() => undefined);
    return next;
  }
}
const wikidataThrottle = new Throttle(400);
const gdeltThrottle = new Throttle(5_500);
export const greenhouseThrottle = new Throttle(500);
const breakers = { wikidata: new CircuitBreaker("Wikidata"), gdelt: new CircuitBreaker("GDELT"), greenhouse: new CircuitBreaker("Greenhouse"), newsroom: new CircuitBreaker("Company newsroom") };
export const sourceBreaker = (source: PublicSource): CircuitBreaker => breakers[source];
export { Throttle };

/** A 404 is an answer ("no such record"), not an outage: it returns null and never trips the breaker. */
export async function getJson(source: PublicSource, url: string, throttle: Throttle, attempts = 3, allowNotFound = false): Promise<unknown> {
  return breakers[source].run(() => withRetry(() => throttle.run(async () => {
    const r = await fetch(url, { headers: { "user-agent": userAgent(), accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
    const text = await r.text();
    if (allowNotFound && r.status === 404) return null;
    if (r.status === 429 || r.status >= 500) throw new AppError("PROVIDER_UNAVAILABLE", `${source} returned HTTP ${r.status}`);
    if (!r.ok) throw new AppError("PROVIDER_UNAVAILABLE", `${source} rejected the request (HTTP ${r.status})`);
    try {
      return JSON.parse(text);
    } catch {
      // GDELT answers rate-limit and error conditions with plain text and HTTP 200.
      throw new AppError("PROVIDER_UNAVAILABLE", `${source} returned a non-JSON response`);
    }
  }), { attempts, baseMs: 3_000, maxMs: 12_000 }));
}

/* ───── Wikidata ───── */
const entitySchema = z.object({
  id: z.string(),
  modified: z.string().optional(),
  labels: z.record(z.string(), z.object({ value: z.string() })).optional(),
  descriptions: z.record(z.string(), z.object({ value: z.string() })).optional(),
  claims: z.record(z.string(), z.array(z.object({
    mainsnak: z.object({ datavalue: z.object({ value: z.unknown() }).optional() }),
    qualifiers: z.record(z.string(), z.array(z.object({ datavalue: z.object({ value: z.unknown() }).optional() }))).optional(),
  }))).optional(),
});
type Entity = z.infer<typeof entitySchema>;
const entitiesResponse = z.object({ entities: z.record(z.string(), entitySchema.or(z.object({ missing: z.string() }).passthrough())) });
const searchResponse = z.object({ query: z.object({ search: z.array(z.object({ title: z.string() })) }) });
const nameSearchResponse = z.object({ search: z.array(z.object({ id: z.string() })).default([]) });

const claimValues = (e: Entity, prop: string): unknown[] => (e.claims?.[prop] ?? []).flatMap((c) => (c.mainsnak.datavalue ? [c.mainsnak.datavalue.value] : []));
const stringClaim = (e: Entity, prop: string): string[] => claimValues(e, prop).filter((v): v is string => typeof v === "string");
const itemClaim = (e: Entity, prop: string): string[] => claimValues(e, prop).flatMap((v) => (v && typeof v === "object" && "id" in v && typeof (v as { id: unknown }).id === "string" ? [(v as { id: string }).id] : []));

/** Most recent headcount: prefers the entry whose "point in time" qualifier is latest, otherwise the last one listed. */
export function latestEmployees(e: Entity): number | undefined {
  const rows = (e.claims?.P1128 ?? []).flatMap((c) => {
    const amount = Number((c.mainsnak.datavalue?.value as { amount?: string } | undefined)?.amount);
    if (!Number.isFinite(amount) || amount <= 0) return [];
    const time = (c.qualifiers?.P585?.[0]?.datavalue?.value as { time?: string } | undefined)?.time ?? "";
    return [{ amount, time }];
  });
  if (!rows.length) return undefined;
  return rows.sort((a, b) => a.time.localeCompare(b.time)).at(-1)!.amount;
}

/** Shortest website wins (the company root rather than a localised sub-page). */
export function pickDomain(e: Entity): string | null {
  const domains = stringClaim(e, "P856").map((u) => ({ u, d: normalizeDomain(u) })).filter((x): x is { u: string; d: string } => Boolean(x.d));
  return domains.sort((a, b) => a.u.length - b.u.length)[0]?.d ?? null;
}

async function fetchEntities(ids: string[], props: string): Promise<Entity[]> {
  const out: Entity[] = [];
  for (let i = 0; i < ids.length; i += 40) {
    const params = new URLSearchParams({ action: "wbgetentities", format: "json", ids: ids.slice(i, i + 40).join("|"), props, languages: "en" });
    const parsed = entitiesResponse.parse(await getJson("wikidata", `${WIKIDATA_API}?${params}`, wikidataThrottle));
    for (const v of Object.values(parsed.entities)) if ("id" in v) out.push(v as Entity);
  }
  return out;
}

const daysAgo = (iso: string | undefined): number => (iso && !Number.isNaN(Date.parse(iso)) ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY)) : 365);
export const wikidataUrl = (id: string): string => `https://www.wikidata.org/wiki/${id}`;
const WIKIDATA_NOTE = "Wikidata, CC0. Community-maintained: verify before relying on it; values may be out of date.";

export const wikidataMeta = {
  id: "wikidata", displayName: "Wikidata (public, free)", simulated: false,
  capabilities: ["account_discovery", "account_research"] as const, costPerRecordUsd: 0, rateLimitPerMin: 60, defaultConfidence: 0.65,
};

export async function wikidataSearch(filter: { markets: string[]; industries: string[]; keywords?: string[]; employeeBands?: string[]; excludeDomains?: string[] }, limit: number): Promise<DirectoryCompany[]> {
  const markets = filter.markets.map((m) => m.toUpperCase()).filter((m) => COUNTRY_ITEMS[m]).slice(0, 4);
  if (!markets.length) return [];
  const terms = [...filter.industries, ...(filter.keywords ?? [])].map(safeTerm).filter(Boolean).slice(0, 4);
  const queries = markets.flatMap((m) => (terms.length ? terms : [""]).map((t) => ({ market: m, term: t })));
  const perQuery = Math.min(50, Math.max(5, Math.ceil((limit * 2) / queries.length)));
  const found = new Map<string, string>();
  for (const q of queries) {
    // Without a topical term, restrict to company-like items so people and places are not returned.
    const expr = `${q.term} haswbstatement:P17=${COUNTRY_ITEMS[q.market]} haswbstatement:P856${q.term ? "" : " haswbstatement:P31=Q891723|P31=Q4830453|P31=Q6881511"}`.trim();
    const params = new URLSearchParams({ action: "query", list: "search", format: "json", srlimit: String(perQuery), srsearch: expr });
    const res = searchResponse.parse(await getJson("wikidata", `${WIKIDATA_API}?${params}`, wikidataThrottle));
    for (const hit of res.query.search) if (!found.has(hit.title)) found.set(hit.title, q.market);
  }
  const entities = await fetchEntities([...found.keys()].slice(0, limit * 3), "labels|descriptions|claims|info");
  const industryIds = [...new Set(entities.flatMap((e) => itemClaim(e, "P452")))].slice(0, 60);
  const industryLabels = new Map((industryIds.length ? await fetchEntities(industryIds, "labels") : []).map((e) => [e.id, e.labels?.en?.value ?? ""]));
  const exclude = new Set((filter.excludeDomains ?? []).map((d) => normalizeDomain(d)).filter(Boolean));
  const companies: DirectoryCompany[] = [];
  for (const e of entities) {
    const name = e.labels?.en?.value;
    const domain = pickDomain(e);
    if (!name || !domain || exclude.has(domain)) continue;
    if (itemClaim(e, "P31").includes("Q5")) continue; // a person with a website
    const band = employeeBand(latestEmployees(e));
    if (!bandMatches(band, filter.employeeBands)) continue;
    const industry = itemClaim(e, "P452").map((id) => industryLabels.get(id)).find(Boolean) ?? "";
    companies.push({ ref: `wikidata:${e.id}`, legalName: name, domain, countryCode: found.get(e.id) ?? "", industry: industry ? industry.replace(/^./, (c) => c.toUpperCase()) : "", employeeBand: band, technologies: [] });
  }
  const seen = new Set<string>();
  const unique = companies.filter((c) => (seen.has(c.domain) ? false : (seen.add(c.domain), true)));
  // Interleave markets so a small limit still represents every requested market instead of filling up with the first.
  const byMarket = markets.map((m) => unique.filter((c) => c.countryCode === m));
  const mixed: DirectoryCompany[] = [];
  for (let i = 0; mixed.length < unique.length; i++) for (const list of byMarket) if (list[i]) mixed.push(list[i]!);
  return mixed.slice(0, limit);
}

/** Looks the company up by name and accepts the match only if its recorded website is the account's domain. */
export async function wikidataProfile(domain: string, name: string): Promise<DirectoryEvidence[]> {
  const params = new URLSearchParams({ action: "wbsearchentities", format: "json", language: "en", type: "item", limit: "6", search: safeTerm(name) });
  const candidates = nameSearchResponse.parse(await getJson("wikidata", `${WIKIDATA_API}?${params}`, wikidataThrottle)).search.map((s) => s.id);
  if (!candidates.length) return [];
  const match = (await fetchEntities(candidates, "labels|descriptions|claims|info")).find((e) => stringClaim(e, "P856").some((u) => {
    const d = normalizeDomain(u);
    return d === domain || d?.endsWith(`.${domain}`) || domain.endsWith(`.${d}`);
  }));
  if (!match) return [];
  const industryIds = itemClaim(match, "P452").slice(0, 4);
  const industries = (industryIds.length ? await fetchEntities(industryIds, "labels") : []).map((e) => e.labels?.en?.value).filter((x): x is string => Boolean(x));
  const countryCodes = Object.entries(COUNTRY_ITEMS).filter(([, q]) => itemClaim(match, "P17").includes(q)).map(([cc]) => COUNTRY_NAMES[cc]);
  const employees = latestEmployees(match);
  const parts = [
    match.descriptions?.en?.value ? match.descriptions.en.value.replace(/^./, (c) => c.toUpperCase()) : null,
    industries.length ? `Industry recorded as ${industries.join(", ")}` : null,
    countryCodes.length ? `Country: ${countryCodes.join(", ")}` : null,
    employees ? `Employees recorded: about ${employees.toLocaleString("en-US")}` : null,
  ].filter((x): x is string => Boolean(x));
  return [{
    ref: `${match.id}:profile`, kind: "profile", sourceName: "Wikidata", sourceUrl: wikidataUrl(match.id), publishedDaysAgo: daysAgo(match.modified),
    summary: (parts.join(". ") || `${match.labels?.en?.value ?? name} has a Wikidata entry`).slice(0, 400), confidence: 0.7, usageNote: WIKIDATA_NOTE,
  }];
}

/* ───── GDELT headlines ───── */
const gdeltResponse = z.object({ articles: z.array(z.object({ url: z.string(), title: z.string(), seendate: z.string().optional(), domain: z.string().optional(), language: z.string().optional() })).default([]) });

type Rule = [kind: string, pattern: RegExp];
/** Deterministic, ordered rules. A headline that matches none is kept as plain "news", never promoted to a signal. */
export const HEADLINE_RULES: Rule[] = [
  ["procurement_rfp", /\b(tender|rfp|request for proposal|bid (invited|awarded|won)|awarded (a )?contract|empanel)/i],
  ["funding", /\b(raises?|raised|secures?|secured|funding round|series [a-f]\b|investment of|ipo|stake sale)/i],
  ["leadership_change", /\b(appoints?|appointed|names? (a )?new|new (ceo|cio|cto|cfo|coo|chro|head of)|steps? down|resigns?|takes charge)/i],
  ["cloud_migration", /\b(cloud migration|migrat\w+ to (the )?(cloud|aws|azure|google cloud)|moves? to (the )?cloud|cloud[- ]first)/i],
  ["technology_modernization", /\b(modernis|moderniz|digital transformation|erp (rollout|implementation)|data platform|analytics platform|ai (platform|adoption)|tech(nology)? overhaul)/i],
  ["hiring", /\b(hiring|recruit\w*|to hire|job openings?|talent drive|plans? to add \d[\d,]* (jobs|employees))/i],
  ["market_entry", /\b(enters?|entering|launch(es|ed)? (in|into|operations in)|forays? into|expands? (in)?to the)/i],
  ["expansion", /\b(expands?|expansion|new (office|facility|plant|campus|warehouse|hub|centre|center)|opens? (a )?new)/i],
  ["transformation_announcement", /\b(transformation (programme|program|journey|initiative)|restructur\w+|strategic (plan|shift))/i],
];

export function classifyHeadline(title: string): string {
  return HEADLINE_RULES.find(([, re]) => re.test(title))?.[0] ?? "news";
}

export function parseSeenDate(s: string | undefined): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s ?? "");
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)) : null;
}

/** The headline must actually name the company: GDELT matches phrases anywhere in the article, which is noisy. */
export const namesCompany = (title: string, name: string): boolean => {
  const core = safeTerm(name).replace(/\b(limited|ltd|pvt|private|llc|inc|corp(oration)?|plc|company|co)\b\.?/gi, "").replace(/\s+/g, " ").trim().toLowerCase();
  return core.length >= 3 && title.toLowerCase().includes(core);
};

export const gdeltMeta = {
  id: "gdelt", displayName: "GDELT news headlines (public, free)", simulated: false,
  capabilities: ["signal_detection", "account_research"] as const, costPerRecordUsd: 0, rateLimitPerMin: 10,
};

export async function gdeltHeadlines(domain: string, name: string, maxRecords = 15): Promise<DirectoryEvidence[]> {
  const phrase = safeTerm(name);
  if (phrase.length < 3) return [];
  const params = new URLSearchParams({ query: `"${phrase}"`, mode: "artlist", format: "json", maxrecords: String(maxRecords), timespan: "3months", sort: "datedesc" });
  const parsed = gdeltResponse.safeParse(await getJson("gdelt", `${GDELT_API}?${params}`, gdeltThrottle, 2));
  if (!parsed.success) return [];
  const seenUrl = new Set<string>();
  const items: DirectoryEvidence[] = [];
  for (const a of parsed.data.articles) {
    if (seenUrl.has(a.url) || !/^https?:\/\//.test(a.url) || !namesCompany(a.title, name)) continue;
    seenUrl.add(a.url);
    const seen = parseSeenDate(a.seendate);
    const kind = classifyHeadline(a.title);
    items.push({
      ref: `gdelt:${urlRef(a.url)}`, kind, sourceName: a.domain ?? "News (via GDELT)", sourceUrl: a.url,
      publishedDaysAgo: seen ? Math.max(0, Math.floor((Date.now() - seen.getTime()) / DAY)) : 30,
      summary: a.title.replace(/\s+/g, " ").trim().slice(0, 300),
      // A headline that names the company is weak evidence of any initiative: a person must still review it.
      confidence: kind === "news" ? 0.4 : 0.5, usageNote: "Headline metadata via GDELT; read the source before relying on it.",
    });
  }
  log.info("gdelt headlines", { domain, found: items.length });
  return items.slice(0, 10);
}
