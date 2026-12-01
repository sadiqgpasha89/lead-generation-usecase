import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

/**
 * A FICTIONAL company directory for demos and tests. Every company, person and event is invented,
 * and every domain uses the reserved ".example" suffix so no message can reach a real mailbox.
 * It stands in for a licensed data provider and is unavailable outside demo mode.
 */
export type DirectoryCompany = { ref: string; legalName: string; domain: string; countryCode: string; industry: string; employeeBand: string; technologies: string[] };
export type DirectoryEvidence = { ref: string; kind: string; sourceName: string; sourceUrl: string; publishedDaysAgo: number; summary: string; confidence: number; usageNote?: string };
export type DirectoryContact = { ref: string; fullName: string; businessEmail: string | null; jobTitle: string; seniority: string; countryCode: string; verification: "verified" | "provider_reported" | "unverified"; confidence: number };

type Seed = [name: string, slug: string, country: string, industry: string, band: string, tech: string[], eventKind: string, eventDaysAgo: number];

const SEEDS: Seed[] = [
  ["Aravali Freight Systems", "aravalifreight", "IN", "Logistics", "1001-5000", ["Power BI", "SQL Server", "Azure"], "technology_modernization", 12],
  ["Blue Dune Insurance Group", "bluedune", "AE", "Insurance", "501-1000", ["Oracle", "Power BI"], "procurement_rfp", 8],
  ["Cedarline Manufacturing", "cedarline", "IN", "Manufacturing", "5001-10000", ["SAP", "Tableau"], "cloud_migration", 25],
  ["Deccan Crest Pharma", "deccancrest", "IN", "Pharmaceuticals", "1001-5000", ["SAP", "AWS", "Snowflake"], "hiring", 6],
  ["Emberstone Retail", "emberstone", "AE", "Retail", "1001-5000", ["Azure", "Dynamics 365"], "expansion", 40],
  ["Falconridge Capital Services", "falconridge", "AE", "Financial Services", "201-500", ["Snowflake", "Tableau"], "leadership_change", 18],
  ["Gulmohar Health Networks", "gulmohar", "IN", "Healthcare", "1001-5000", ["Oracle", "AWS"], "transformation_announcement", 33],
  ["Harbourlight Logistics", "harbourlight", "AE", "Logistics", "501-1000", ["Azure", "Databricks"], "cloud_migration", 4],
  ["Indus Meridian Bank", "indusmeridian", "IN", "Financial Services", "10001+", ["Oracle", "Power BI", "Databricks"], "procurement_rfp", 15],
  ["Juniper Sands Hospitality", "junipersands", "AE", "Hospitality", "501-1000", ["Salesforce"], "market_entry", 70],
  ["Kestrel Components", "kestrelcomponents", "IN", "Manufacturing", "201-500", ["SQL Server"], "hiring", 130],
  ["Lotus Quay Insurance", "lotusquay", "IN", "Insurance", "1001-5000", ["Power BI", "AWS"], "technology_modernization", 21],
  ["Mirage Peak Technologies", "miragepeak", "AE", "Technology", "201-500", ["AWS", "Kubernetes"], "funding", 11],
  ["Nilgiri Process Labs", "nilgiriprocess", "IN", "Professional Services", "501-1000", ["SAP", "Tableau"], "hiring", 55],
  ["Oryx Valley Distribution", "oryxvalley", "AE", "Retail", "501-1000", ["SAP", "Power BI"], "technology_modernization", 3],
  ["Palmyra Coast Energy", "palmyracoast", "SA", "Energy", "1001-5000", ["Oracle"], "expansion", 29],
];

const EVENTS: Record<string, (name: string) => string> = {
  technology_modernization: (n) => `${n} announced a programme to consolidate and modernise enterprise reporting platforms.`,
  procurement_rfp: (n) => `${n} published a request for proposal covering analytics and data integration services.`,
  cloud_migration: (n) => `${n} stated it is migrating analytics workloads to a public cloud platform.`,
  hiring: (n) => `${n} listed several open data engineering and BI roles.`,
  expansion: (n) => `${n} announced new operating locations this year.`,
  leadership_change: (n) => `${n} appointed a new head of data and analytics.`,
  transformation_announcement: (n) => `${n} described a multi-year digital transformation initiative.`,
  market_entry: (n) => `${n} announced entry into an additional regional market.`,
  funding: (n) => `${n} reported closing a funding round to expand its product engineering.`,
};

const PEOPLE = ["Anika Rao", "Omar Haddad", "Priya Menon", "Yusuf Karim", "Meera Iyer", "Tariq Aziz", "Kavya Nair", "Layla Mansour", "Rohan Bhat", "Farah Siddiqui", "Arjun Pillai", "Huda Rahman", "Neel Joshi", "Samira Qureshi", "Vikram Sethi", "Dalia Nasser"];
const TITLES = ["Chief Information Officer", "Head of Data", "Chief Technology Officer", "Head of BI", "Analytics Director", "Head of Cloud", "Chief Data Officer", "Data Platform Lead"];

const company = ([legalName, slug, countryCode, industry, employeeBand, technologies]: Seed): DirectoryCompany =>
  ({ ref: `demo:${slug}`, legalName, domain: `${slug}.example`, countryCode, industry, employeeBand, technologies });

function contactsFor(index: number): DirectoryContact[] {
  const [, slug, countryCode] = SEEDS[index]!;
  if (slug === "kestrelcomponents") return [];
  const make = (offset: number, suffix: string): DirectoryContact => {
    const fullName = PEOPLE[(index + offset) % PEOPLE.length]!;
    const first = fullName.split(" ")[0]!.toLowerCase();
    const verification = offset === 0 ? (index % 4 === 3 ? "provider_reported" : "verified") : "provider_reported";
    return {
      ref: `demo:${slug}:${suffix}`, fullName, businessEmail: index === 9 && offset ? null : `${first}.${suffix}@${slug}.example`,
      jobTitle: TITLES[(index + offset * 3) % TITLES.length]!, seniority: offset ? "director" : "executive", countryCode,
      verification: index === 13 ? "unverified" : verification, confidence: offset ? 0.7 : 0.88,
    };
  };
  return [make(0, "a"), make(7, "b")];
}

export interface DataProvider {
  readonly name: string;
  search(filter: { markets: string[]; industries: string[] }, limit: number): Promise<DirectoryCompany[]>;
  evidence(domain: string): Promise<DirectoryEvidence[]>;
  contacts(domain: string): Promise<DirectoryContact[]>;
}

export const demoDirectory: DataProvider = {
  name: "demo_directory",
  async search(filter, limit) {
    return SEEDS.map(company)
      .filter((c) => (!filter.markets.length || filter.markets.includes(c.countryCode)) && (!filter.industries.length || filter.industries.includes(c.industry)))
      .slice(0, limit);
  },
  async evidence(domain) {
    const i = SEEDS.findIndex(([, slug]) => `${slug}.example` === domain);
    if (i < 0) return [];
    const [name, slug, country, industry, band, tech, kind, days] = SEEDS[i]!;
    return [
      { ref: `${slug}:profile`, kind: "profile", sourceName: "Fictional demo company directory", sourceUrl: `https://${slug}.example/about`, publishedDaysAgo: 60, summary: `${name} operates in ${industry} (${country}) with ${band} employees.`, confidence: 0.85 },
      { ref: `${slug}:tech`, kind: "technology", sourceName: "Fictional demo technology listing", sourceUrl: `https://${slug}.example/careers`, publishedDaysAgo: 45, summary: `Public role descriptions mention ${tech.join(", ")}.`, confidence: 0.7 },
      { ref: `${slug}:event`, kind, sourceName: "Fictional demo newswire", sourceUrl: `https://news.example/${slug}/${kind}`, publishedDaysAgo: days, summary: EVENTS[kind]!(name), confidence: kind === "procurement_rfp" ? 0.9 : 0.78 },
    ];
  },
  async contacts(domain) {
    const i = SEEDS.findIndex(([, slug]) => `${slug}.example` === domain);
    return i < 0 ? [] : contactsFor(i);
  },
};

let override: DataProvider | undefined;
export const setDataProvider = (p: DataProvider | undefined): void => void (override = p);
export function dataProvider(): DataProvider {
  if (override) return override;
  if (!env().DEMO_MODE) throw new AppError("PROVIDER_UNAVAILABLE", "No licensed data provider is configured. Import accounts by CSV or connect a provider.");
  return demoDirectory;
}
