import { z } from "zod";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { CircuitBreaker, withRetry } from "@/lib/resilience";
import { demoDirectory, type DirectoryCompany, type DirectoryContact, type DirectoryEvidence } from "./demo-directory";

export type ProviderCapability = "account_discovery" | "account_research" | "contact_enrichment" | "contact_verification" | "signal_detection" | "firmographic_enrichment";

export type ProviderMetadata = {
  readonly id: string;
  readonly displayName: string;
  readonly simulated: boolean;
  readonly capabilities: readonly ProviderCapability[];
  readonly costPerRecordUsd: number;
  readonly rateLimitPerMin: number;
};

export type DiscoveryFilter = {
  markets: string[];
  industries: string[];
  employeeBands?: string[];
  technologies?: string[];
  keywords?: string[];
  excludeDomains?: string[];
};

export interface AccountDiscoveryProvider {
  readonly meta: ProviderMetadata;
  search(filter: DiscoveryFilter, limit: number): Promise<DirectoryCompany[]>;
  health(): Promise<{ ok: boolean; detail: string }>;
}

export interface AccountResearchProvider {
  readonly meta: ProviderMetadata;
  evidence(domain: string): Promise<DirectoryEvidence[]>;
}

export interface ContactEnrichmentProvider {
  readonly meta: ProviderMetadata;
  contacts(domain: string): Promise<DirectoryContact[]>;
}

/** Company attributes for one domain. Every field is optional: a provider reports only what it knows. */
export type Firmographics = { ref: string; legalName?: string; industry?: string; employeeBand?: string; countryCode?: string; technologies?: string[]; confidence: number };
export interface FirmographicProvider {
  readonly meta: ProviderMetadata;
  firmographics(domain: string): Promise<Firmographics | null>;
}

export interface ContactVerificationProvider {
  readonly meta: ProviderMetadata;
  verify(email: string): Promise<{ status: "verified" | "provider_reported" | "invalid" | "unverified"; confidence: number; checkedAt: string }>;
}

export interface SignalProvider {
  readonly meta: ProviderMetadata;
  fetchEvents(domain: string): Promise<DirectoryEvidence[]>;
}

export interface WebAnalyticsProvider {
  readonly name: string;
  readonly configured: boolean;
  fetchAccountPageviews(domain: string, sinceIso: string): Promise<{ configured: boolean; sessions: number | null; note: string }>;
}

export interface AdsProvider {
  readonly name: string;
  readonly configured: boolean;
  fetchCampaignSpend(sinceIso: string): Promise<{ configured: boolean; spendUsd: number | null; currency: string; note: string }>;
}

const demoMeta: ProviderMetadata = {
  id: "demo_directory",
  displayName: "Fictional Demo Directory",
  simulated: true,
  capabilities: ["account_discovery", "account_research", "contact_enrichment", "contact_verification", "signal_detection"],
  costPerRecordUsd: 0,
  rateLimitPerMin: 120,
};

export const demoProviders: AccountDiscoveryProvider & AccountResearchProvider & ContactEnrichmentProvider & ContactVerificationProvider & SignalProvider & FirmographicProvider = {
  meta: demoMeta,
  async health() {
    return { ok: env().DEMO_MODE, detail: env().DEMO_MODE ? "Demo directory active (.example domains only)." : "Disabled outside DEMO_MODE." };
  },
  async search(filter, limit) {
    const base = await demoDirectory.search({ markets: filter.markets, industries: filter.industries }, 50);
    return base
      .filter((c) => !filter.employeeBands?.length || filter.employeeBands.includes(c.employeeBand))
      .filter((c) => !filter.technologies?.length || filter.technologies.some((t) => c.technologies.some((ct) => ct.toLowerCase().includes(t.toLowerCase()))))
      .filter((c) => !filter.keywords?.length || filter.keywords.some((kw) => `${c.legalName} ${c.industry} ${c.technologies.join(" ")}`.toLowerCase().includes(kw.toLowerCase())))
      .filter((c) => !filter.excludeDomains?.length || !filter.excludeDomains.includes(c.domain))
      .slice(0, limit);
  },
  evidence: (domain) => demoDirectory.evidence(domain),
  contacts: (domain) => demoDirectory.contacts(domain),
  async firmographics(domain) {
    const [c] = await demoDirectory.search({ markets: [], industries: [] }, 50).then((all) => all.filter((x) => x.domain === domain));
    return c ? { ref: c.ref, legalName: c.legalName, industry: c.industry, employeeBand: c.employeeBand, countryCode: c.countryCode, technologies: c.technologies, confidence: 0.7 } : null;
  },
  async verify(email) {
    if (!email.endsWith(".example")) return { status: "unverified", confidence: 0.2, checkedAt: new Date().toISOString() };
    return { status: "verified", confidence: 0.9, checkedAt: new Date().toISOString() };
  },
  async fetchEvents(domain) {
    const items = await demoDirectory.evidence(domain);
    return items.filter((e) => !["profile", "technology"].includes(e.kind));
  },
};

const httpCompanySchema = z.array(z.object({
  ref: z.string(), legalName: z.string(), domain: z.string(), countryCode: z.string(), industry: z.string(),
  employeeBand: z.string(), technologies: z.array(z.string()).default([]),
}));
const httpEvidenceSchema = z.array(z.object({
  ref: z.string(), kind: z.string(), sourceName: z.string(), sourceUrl: z.string(),
  publishedDaysAgo: z.number(), summary: z.string(), confidence: z.number(),
}));
const httpContactSchema = z.array(z.object({
  ref: z.string(), fullName: z.string(), businessEmail: z.string().nullable(), jobTitle: z.string(),
  seniority: z.string(), countryCode: z.string(), verification: z.enum(["verified", "provider_reported", "unverified"]), confidence: z.number(),
}));

const httpFirmographicSchema = z.object({
  ref: z.string(), legalName: z.string().optional(), industry: z.string().optional(), employeeBand: z.string().optional(), countryCode: z.string().optional(),
  technologies: z.array(z.string()).optional(), confidence: z.number(),
}).nullable();

const httpBreaker = new CircuitBreaker("Licensed data provider");

function createHttpProvider(): AccountDiscoveryProvider & AccountResearchProvider & ContactEnrichmentProvider & SignalProvider & FirmographicProvider {
  const baseUrl = env().DATA_PROVIDER_URL!.replace(/\/$/, "");
  const apiKey = env().DATA_PROVIDER_API_KEY ?? "";
  const post = async <T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> => {
    const res = await httpBreaker.run(() => withRetry(async () => {
      const r = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new AppError("PROVIDER_UNAVAILABLE", `Provider returned HTTP ${r.status}`);
      return r.json();
    }));
    return schema.parse(res);
  };
  return {
    meta: {
      id: "licensed_http",
      displayName: "Configured Licensed Data Provider",
      simulated: false,
      capabilities: ["account_discovery", "account_research", "contact_enrichment", "signal_detection", "firmographic_enrichment"],
      costPerRecordUsd: 0.05,
      rateLimitPerMin: 60,
    },
    async health() {
      return { ok: httpBreaker.state !== "open", detail: `Endpoint ${baseUrl} (breaker: ${httpBreaker.state})` };
    },
    search: (filter, limit) => post("/accounts/search", { filter, limit }, httpCompanySchema),
    evidence: (domain) => post("/accounts/evidence", { domain }, httpEvidenceSchema),
    contacts: (domain) => post("/contacts/enrich", { domain }, httpContactSchema),
    fetchEvents: (domain) => post("/signals/events", { domain }, httpEvidenceSchema),
    // Contract this repo defines for a licensed provider adapter: POST /accounts/firmographics {domain} returns one object or null.
    firmographics: (domain) => post("/accounts/firmographics", { domain }, httpFirmographicSchema),
  };
}

let customDiscoveryProviders: AccountDiscoveryProvider[] | undefined;
export const setDiscoveryProviders = (providers: AccountDiscoveryProvider[] | undefined): void => {
  customDiscoveryProviders = providers;
};

export function getDiscoveryProviders(): AccountDiscoveryProvider[] {
  if (customDiscoveryProviders) return customDiscoveryProviders;
  const list: AccountDiscoveryProvider[] = [];
  if (env().DATA_PROVIDER_URL) list.push(createHttpProvider());
  if (env().DEMO_MODE) list.push(demoProviders);
  return list;
}

let customFirmographicProviders: FirmographicProvider[] | undefined;
export const setFirmographicProviders = (providers: FirmographicProvider[] | undefined): void => {
  customFirmographicProviders = providers;
};

export function getFirmographicProviders(): FirmographicProvider[] {
  if (customFirmographicProviders) return customFirmographicProviders;
  const list: FirmographicProvider[] = [];
  if (env().DATA_PROVIDER_URL) list.push(createHttpProvider());
  if (env().DEMO_MODE) list.push(demoProviders);
  return list;
}

let customContactProviders: ContactEnrichmentProvider[] | undefined;
export const setContactProviders = (providers: ContactEnrichmentProvider[] | undefined): void => {
  customContactProviders = providers;
};

/** Every configured source of contact data, in registry order. The per-organisation waterfall decides which are used and in what order. */
export function getContactProviders(): ContactEnrichmentProvider[] {
  if (customContactProviders) return customContactProviders;
  const list: ContactEnrichmentProvider[] = [];
  if (env().DATA_PROVIDER_URL) list.push(createHttpProvider());
  if (env().DEMO_MODE) list.push(demoProviders);
  return list;
}

let customVerifier: ContactVerificationProvider | undefined;
/** Test seam: replace the verification provider. */
export const setVerificationProvider = (provider: ContactVerificationProvider | undefined): void => {
  customVerifier = provider;
};

export function getVerificationProvider(): ContactVerificationProvider {
  if (customVerifier) return customVerifier;
  if (env().DEMO_MODE) return demoProviders;
  throw new AppError("PROVIDER_UNAVAILABLE", "No licensed contact verification provider is configured.");
}
