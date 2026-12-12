import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { accountStatusEnum, accounts, contacts, verificationEnum } from "@/db/schema";
import { invalid } from "@/lib/errors";
import { isUuid } from "@/db/tenant";

/**
 * Structured filter AST shared by company and people search (and MCP). It is data, never SQL: every field and
 * operator is validated against a registry and compiled to a parameterised drizzle fragment.
 */
export const OPS = ["eq", "neq", "in", "nin", "contains", "ncontains", "gte", "lte", "between", "has"] as const;
export type Op = (typeof OPS)[number];
export type Condition = { field: string; op: Op; value?: unknown };
export type Group = { op: "and" | "or"; not?: boolean; children: Node[] };
export type Node = Condition | Group;

export const MAX_DEPTH = 4;
export const MAX_NODES = 40;

const condition = z.object({ field: z.string().min(1).max(40), op: z.enum(OPS), value: z.unknown().optional() }).strict();
export const filterSchema: z.ZodType<Node> = z.lazy(() => z.union([
  z.object({ op: z.enum(["and", "or"]), not: z.boolean().optional(), children: z.array(filterSchema).min(1).max(MAX_NODES) }).strict(),
  condition,
]));

const isGroup = (n: Node): n is Group => n.op === "and" || n.op === "or";
const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

type FieldDef = { label: string; kind: "text" | "list" | "number" | "range" | "bool" | "enum" | "signal" | "intent" | "audience"; ops: Op[]; needsPii?: boolean; enum?: readonly string[]; build: (op: Op, value: never) => SQL };
const textOps: Op[] = ["contains", "ncontains", "eq", "neq"];
const listOps: Op[] = ["in", "nin", "eq", "neq"];
const numOps: Op[] = ["gte", "lte", "between"];

const strings = z.array(z.string().trim().min(1).max(100)).min(1).max(50);
const str = z.string().trim().min(1).max(100);

/** Pure helpers so the rules are unit-testable. */
export const TITLE_SYNONYMS: Record<string, string[]> = {
  cio: ["chief information officer", "cio"], cto: ["chief technology officer", "cto"], ciso: ["chief information security officer", "ciso", "head of security"],
  cfo: ["chief financial officer", "cfo"], ceo: ["chief executive officer", "ceo"], coo: ["chief operating officer", "coo"], cmo: ["chief marketing officer", "cmo"],
  vp: ["vp", "vice president"], "vice president": ["vp", "vice president"], director: ["director", "head of"], "head of": ["head of", "director"],
};
export const expandTitle = (term: string): string[] => [...new Set([term.toLowerCase(), ...(TITLE_SYNONYMS[term.toLowerCase()] ?? [])])];

function textSql(col: SQL, op: Op, v: string): SQL {
  if (op === "eq") return sql`lower(${col}) = ${v.toLowerCase()}`;
  if (op === "neq") return sql`(${col} is null or lower(${col}) <> ${v.toLowerCase()})`;
  if (op === "ncontains") return sql`(${col} is null or ${col} not ilike ${like(v)})`;
  return sql`${col} ilike ${like(v)}`;
}
function listSql(col: SQL, op: Op, v: string | string[]): SQL {
  const items = (Array.isArray(v) ? v : [v]).map((x) => x.toLowerCase());
  const inList = sql`lower(${col}) in (${sql.join(items.map((i) => sql`${i}`), sql`, `)})`;
  return op === "nin" || op === "neq" ? sql`(${col} is null or not ${inList})` : inList;
}
const score = sql`coalesce((select s.total_score from lead_score_snapshots s where s.account_id = ${accounts.id} and s.is_latest = true limit 1), -1)`;
function numSql(col: SQL, op: Op, v: number | [number, number]): SQL {
  if (op === "between") return sql`${col} between ${(v as [number, number])[0]} and ${(v as [number, number])[1]}`;
  return op === "gte" ? sql`${col} >= ${v as number}` : sql`${col} <= ${v as number}`;
}

/** Fresh intent for a topic: the latest observation is recent and meets the minimum. Shared with audiences. */
export function intentExists(organizationId: string, accountId: SQL, topicId: string, minScore = 0, lookbackDays = 30): SQL {
  const since = new Date(Date.now() - lookbackDays * 86_400_000).toISOString();
  return sql`exists (
    select 1 from intent_observations o
    where o.organization_id = ${organizationId} and o.account_id = ${accountId} and o.topic_id = ${topicId}
      and o.score >= ${minScore} and o.observed_at >= ${since}::timestamptz
      and o.observed_at = (select max(o2.observed_at) from intent_observations o2 where o2.account_id = o.account_id and o2.topic_id = o.topic_id))`;
}

const signalValue = z.object({ type: str.optional(), withinDays: z.number().int().min(1).max(365).default(90), includePending: z.boolean().default(false) }).strict();
const intentValue = z.object({ topicId: z.uuid(), minScore: z.number().int().min(0).max(100).default(0), lookbackDays: z.number().int().min(1).max(365).default(30) }).strict();

const accountTech = (v: string) => sql`exists (select 1 from jsonb_array_elements_text(${accounts.technologies}) t where lower(t) = ${v.toLowerCase()})`;
const bool = z.boolean();

export type Scope = "accounts" | "contacts";
function accountFields(org: string): Record<string, FieldDef & { parse: z.ZodType }> {
  return {
    name: { label: "Company name", kind: "text", ops: textOps, parse: str, build: (op, v: string) => textSql(sql`${accounts.legalName}`, op, v) },
    domain: { label: "Domain", kind: "text", ops: textOps, parse: str, build: (op, v: string) => textSql(sql`${accounts.primaryDomain}`, op, v) },
    country: { label: "Country (ISO code)", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${accounts.countryCode}`, op, v) },
    industry: { label: "Industry", kind: "list", ops: [...listOps, "contains"], parse: z.union([str, strings]), build: (op, v: string | string[]) => op === "contains" ? textSql(sql`${accounts.industry}`, op, v as string) : listSql(sql`${accounts.industry}`, op, v) },
    employeeBand: { label: "Employee band", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${accounts.employeeBand}`, op, v) },
    status: { label: "Status", kind: "enum", enum: accountStatusEnum.enumValues, ops: ["eq", "neq", "in", "nin"], parse: z.union([z.enum(accountStatusEnum.enumValues), z.array(z.enum(accountStatusEnum.enumValues)).min(1)]), build: (op, v: string | string[]) => listSql(sql`${accounts.status}::text`, op, v) },
    technology: { label: "Uses technology", kind: "text", ops: ["has"], parse: str, build: (_op, v: string) => accountTech(v) },
    score: { label: "Fit score", kind: "range", ops: numOps, parse: z.union([z.number().int().min(0).max(100), z.tuple([z.number().int().min(0).max(100), z.number().int().min(0).max(100)])]), build: (op, v: number | [number, number]) => numSql(score, op, v) },
    signal: {
      label: "Has buying signal", kind: "signal", ops: ["has"], parse: signalValue,
      build: (_op, v: z.infer<typeof signalValue>) => sql`exists (select 1 from buying_signals b where b.organization_id = ${org} and b.account_id = ${accounts.id}
        and b.status in (${sql.join((v.includePending ? ["accepted", "pending_review"] : ["accepted"]).map((s) => sql`${s}`), sql`, `)})
        and b.detected_at >= ${new Date(Date.now() - v.withinDays * 86_400_000).toISOString()}::timestamptz ${v.type ? sql`and b.signal_type = ${v.type}` : sql``})`,
    },
    intent: { label: "Intent on topic", kind: "intent", ops: ["has"], parse: intentValue, build: (_op, v: z.infer<typeof intentValue>) => intentExists(org, sql`${accounts.id}`, v.topicId, v.minScore, v.lookbackDays) },
    inAudience: {
      label: "In audience", kind: "audience", ops: ["in"], parse: z.uuid(),
      build: (_op, v: string) => sql`exists (select 1 from audience_list_members m where m.organization_id = ${org} and m.audience_id = ${v} and m.account_id = ${accounts.id})`,
    },
    hasContacts: { label: "Has contacts", kind: "bool", ops: ["eq"], parse: bool, build: (_op, v: boolean) => v ? sql`exists (select 1 from account_contacts ac where ac.account_id = ${accounts.id})` : sql`not exists (select 1 from account_contacts ac where ac.account_id = ${accounts.id})` },
  };
}

function contactFields(org: string): Record<string, FieldDef & { parse: z.ZodType }> {
  return {
    title: {
      label: "Job title (with synonyms)", kind: "text", ops: ["contains", "ncontains"], parse: str,
      build: (op, v: string) => { const any = sql.join(expandTitle(v).map((t) => sql`${contacts.jobTitle} ilike ${like(t)}`), sql` or `); return op === "contains" ? sql`(${any})` : sql`(${contacts.jobTitle} is null or not (${any}))`; },
    },
    seniority: { label: "Seniority", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${contacts.seniority}`, op, v) },
    department: { label: "Department", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${contacts.department}`, op, v) },
    country: { label: "Country (ISO code)", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${contacts.countryCode}`, op, v) },
    verification: { label: "Verification", kind: "enum", enum: verificationEnum.enumValues, ops: ["eq", "neq", "in", "nin"], parse: z.union([z.enum(verificationEnum.enumValues), z.array(z.enum(verificationEnum.enumValues)).min(1)]), build: (op, v: string | string[]) => listSql(sql`${contacts.verificationStatus}::text`, op, v) },
    name: { label: "Person name", kind: "text", ops: ["contains", "eq"], needsPii: true, parse: str, build: (op, v: string) => textSql(sql`${contacts.fullName}`, op, v) },
    accountName: { label: "Company name", kind: "text", ops: textOps, parse: str, build: (op, v: string) => textSql(sql`${accounts.legalName}`, op, v) },
    accountIndustry: { label: "Company industry", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${accounts.industry}`, op, v) },
    accountCountry: { label: "Company country", kind: "list", ops: listOps, parse: z.union([str, strings]), build: (op, v: string | string[]) => listSql(sql`${accounts.countryCode}`, op, v) },
    accountIntent: { label: "Company intent on topic", kind: "intent", ops: ["has"], parse: intentValue, build: (_op, v: z.infer<typeof intentValue>) => intentExists(org, sql`${accounts.id}`, v.topicId, v.minScore, v.lookbackDays) },
    suppressed: {
      label: "Suppressed", kind: "bool", ops: ["eq"], parse: bool,
      build: (_op, v: boolean) => v ? sql`exists (select 1 from suppression_entries s where s.contact_id = ${contacts.id})` : sql`not exists (select 1 from suppression_entries s where s.contact_id = ${contacts.id})`,
    },
  };
}

export const fieldCatalogue = (scope: Scope) => Object.entries((scope === "accounts" ? accountFields : contactFields)("")).map(([key, f]) => ({ key, label: f.label, kind: f.kind, ops: f.ops, enum: f.enum, needsPii: f.needsPii ?? false }));

/** Structural limits and per-field validation. Throws a VALIDATION_ERROR naming the offending field. */
export function compileFilter(scope: Scope, organizationId: string, root: Node | undefined, opts: { canReadPii: boolean }): SQL | undefined {
  if (!root) return undefined;
  const fields = (scope === "accounts" ? accountFields : contactFields)(organizationId);
  if (!isUuid(organizationId)) throw invalid("Workspace is not valid.");
  let nodes = 0;
  const walk = (n: Node, depth: number): SQL => {
    if (++nodes > MAX_NODES) throw invalid(`A filter can have at most ${MAX_NODES} conditions and groups.`);
    if (isGroup(n)) {
      if (depth > MAX_DEPTH) throw invalid(`Groups can be nested at most ${MAX_DEPTH} levels deep.`);
      const parts = n.children.map((c) => walk(c, depth + 1));
      const joined = sql`(${sql.join(parts, n.op === "and" ? sql` and ` : sql` or `)})`;
      return n.not ? sql`(not ${joined})` : joined;
    }
    const def = fields[n.field];
    if (!def) throw invalid(`Unknown field "${n.field}".`);
    if (def.needsPii && !opts.canReadPii) throw invalid(`Filtering by ${def.label.toLowerCase()} requires access to personal data.`);
    if (!def.ops.includes(n.op)) throw invalid(`"${n.op}" is not valid for ${def.label}.`);
    const parsed = def.parse.safeParse(n.value);
    if (!parsed.success) throw invalid(`Value for ${def.label}: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
    if (n.op === "between" && !(Array.isArray(parsed.data) && parsed.data[0] <= parsed.data[1])) throw invalid(`${def.label}: use [min, max] for between.`);
    if ((n.op === "gte" || n.op === "lte") && Array.isArray(parsed.data)) throw invalid(`${def.label}: ${n.op} takes a single number.`);
    if ((n.op === "in" || n.op === "nin") && !Array.isArray(parsed.data) && def.kind === "list") return def.build(n.op, [parsed.data] as never);
    return def.build(n.op, parsed.data as never);
  };
  return walk(root, 1);
}

export const encodeFilter = (n: Node): string => Buffer.from(JSON.stringify(n)).toString("base64url");
export function decodeFilter(raw: string | undefined): Node | undefined {
  if (!raw) return undefined;
  try { return filterSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString())); } catch { throw invalid("The filter in this link is not valid."); }
}
