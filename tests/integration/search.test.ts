import { beforeAll, describe, expect, it } from "vitest";
import { createAccount } from "@/modules/accounts/service";
import { createAudience } from "@/modules/audiences/service";
import { createContact } from "@/modules/contacts/service";
import { createTopic, recordObservations } from "@/modules/intent/service";
import { addManualSuppression } from "@/modules/governance/suppression";
import { decodeFilter, encodeFilter, expandTitle, MAX_DEPTH, type Node } from "@/modules/search/filter";
import { searchCompanies, searchPeople } from "@/modules/search/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const names = (r: { rows: { name: string }[] }) => r.rows.map((x) => x.name).sort();

describe("filter helpers", () => {
  it("expands title synonyms and round-trips encoded filters", () => {
    expect(expandTitle("CIO")).toContain("chief information officer");
    const f: Node = { op: "or", children: [{ field: "country", op: "in", value: ["IN", "AE"] }] };
    expect(decodeFilter(encodeFilter(f))).toEqual(f);
    expect(() => decodeFilter("%%%")).toThrow();
  });
});

describe("company search", () => {
  it("combines nested AND / OR / NOT, technology, intent and audience conditions", async () => {
    const marketer = await org.as("marketer");
    const tag = uniq();
    const mk = (n: string, industry: string, country: string, technologies: string[]) =>
      createAccount(marketer, { legalName: `${n} ${tag}`, domain: `${n.toLowerCase()}-${tag}.example`, industry, countryCode: country, technologies });
    const a = await mk("Alpha", `Fintech-${tag}`, "IN", ["Snowflake", "dbt"]);
    const b = await mk("Beta", `Fintech-${tag}`, "AE", ["Databricks"]);
    const c = await mk("Gamma", `Retail-${tag}`, "IN", ["Snowflake"]);
    const topic = await createTopic(marketer, { name: `Topic ${tag}`, keywords: [] });
    await recordObservations(marketer, { topicId: topic.id, observations: [{ domain: `beta-${tag}.example`, score: 80, observedAt: new Date(Date.now() - 3600_000), sourceType: "licensed_provider", sourceName: "P" }] });
    const industry = { field: "industry", op: "eq", value: `Fintech-${tag}` } as const;

    expect(names(await searchCompanies(marketer, { limit: 50, filter: { op: "and", children: [industry, { field: "country", op: "eq", value: "IN" }] } }))).toEqual([`Alpha ${tag}`]);
    expect(names(await searchCompanies(marketer, { limit: 50, filter: { op: "or", children: [{ op: "and", children: [industry, { field: "technology", op: "has", value: "databricks" }] }, { field: "name", op: "contains", value: `gamma ${tag}` }] } }))).toEqual([`Beta ${tag}`, `Gamma ${tag}`]);
    expect(names(await searchCompanies(marketer, { limit: 50, filter: { op: "and", children: [industry, { op: "and", not: true, children: [{ field: "country", op: "in", value: ["AE"] }] }] } }))).toEqual([`Alpha ${tag}`]);
    expect(names(await searchCompanies(marketer, { limit: 50, filter: { field: "intent", op: "has", value: { topicId: topic.id, minScore: 50 } } }))).toEqual([`Beta ${tag}`]);
    const aud = await createAudience(marketer, { name: `Aud ${tag}`, kind: "static", criteria: {}, accountIds: [a.accountId, c.accountId] });
    const inAud = await searchCompanies(marketer, { limit: 50, filter: { op: "and", children: [{ field: "inAudience", op: "in", value: aud.id }, { field: "technology", op: "has", value: "dbt" }] } });
    expect(names(inAud)).toEqual([`Alpha ${tag}`]);
    expect(inAud.total).toBe(1);
    expect(b.accountId).toBeTruthy();
  });

  it("filters by signal presence and fit score, and paginates by cursor", async () => {
    const marketer = await org.as("marketer");
    const all = await searchCompanies(marketer, { limit: 3, filter: { field: "score", op: "gte", value: 0 } });
    expect(all.rows.length).toBeLessThanOrEqual(3);
    if (all.nextCursor) expect((await searchCompanies(marketer, { limit: 3, cursor: all.nextCursor, filter: { field: "score", op: "gte", value: 0 } })).rows[0]?.id).not.toBe(all.rows[0]?.id);
    const none = await searchCompanies(marketer, { limit: 5, filter: { field: "signal", op: "has", value: { type: "funding", withinDays: 1 } } });
    for (const r of none.rows) expect(r.signalCount).toBeGreaterThan(0);
  });

  it("rejects unknown fields, bad operators, bad values and over-deep or oversized filters", async () => {
    const m = await org.as("marketer");
    const bad = (filter: Node) => expectCode(searchCompanies(m, { limit: 5, filter }), "VALIDATION_ERROR");
    await bad({ field: "password", op: "eq", value: "x" });
    await bad({ field: "country", op: "gte", value: 3 });
    await bad({ field: "score", op: "between", value: [90, 10] });
    await bad({ field: "status", op: "eq", value: "nonsense" });
    await bad({ field: "industry", op: "eq", value: "'; drop table target_accounts; --".repeat(10) });
    let deep: Node = { field: "country", op: "eq", value: "IN" };
    for (let i = 0; i < MAX_DEPTH + 1; i++) deep = { op: "and", children: [deep] };
    await bad(deep);
    await bad({ op: "or", children: Array.from({ length: 41 }, () => ({ field: "country", op: "eq", value: "IN" })) });
    // Injection-shaped values are only ever parameters, and match nothing.
    expect((await searchCompanies(m, { limit: 5, filter: { field: "name", op: "contains", value: "' or 1=1 --" } })).rows).toHaveLength(0);
  });

  it("isolates tenants", async () => {
    const outsider = await otherOrganization();
    const marker = `iso-${uniq()}`;
    await createAccount(outsider, { legalName: `Hidden ${marker}`, domain: `${marker}.example`, technologies: [] });
    expect((await searchCompanies(await org.as("owner"), { limit: 5, filter: { field: "name", op: "contains", value: marker } })).rows).toHaveLength(0);
    expect((await searchCompanies(outsider, { limit: 5, filter: { field: "name", op: "contains", value: marker } })).rows).toHaveLength(1);
  });
});

describe("people search", () => {
  it("finds by title synonym, seniority-free filters and suppression, masking PII for restricted roles", async () => {
    const marketer = await org.as("marketer");
    const tag = uniq();
    const acc = await createAccount(marketer, { legalName: `People Co ${tag}`, domain: `people-${tag}.example`, industry: `Ind-${tag}`, technologies: [] });
    const cio = await createContact(marketer, { accountId: acc.accountId, fullName: `Asha Cio${tag}`, jobTitle: "Chief Information Officer", businessEmail: `asha@people-${tag}.example`, sourceNote: "Entered in test" });
    await createContact(marketer, { accountId: acc.accountId, fullName: `Ravi Eng${tag}`, jobTitle: "Software Engineer", sourceNote: "Entered in test" });
    const inCo = { field: "accountName", op: "contains", value: `people co ${tag}` } as const;

    const r = await searchPeople(marketer, { limit: 25, page: 1, filter: { op: "and", children: [inCo, { field: "title", op: "contains", value: "CIO" }] } });
    expect(r.rows.map((x) => x.id)).toEqual([cio.id]);
    expect(r.rows[0]!.name).toContain("Asha");
    expect(r.total).toBe(1);
    expect((await searchPeople(marketer, { limit: 25, page: 1, filter: { op: "and", children: [inCo, { field: "title", op: "ncontains", value: "CIO" }] } })).rows).toHaveLength(1);

    await addManualSuppression(marketer, { contactId: cio.id, reason: "Requested opt-out" });
    expect((await searchPeople(marketer, { limit: 25, page: 1, filter: { op: "and", children: [inCo, { field: "suppressed", op: "eq", value: true }] } })).rows[0]?.suppressed).toBe(true);

    const analyst = await org.as("analyst");
    const masked = await searchPeople(analyst, { limit: 25, page: 1, filter: inCo });
    expect(masked.rows.every((x) => x.name.endsWith("•••") && !(x.email ?? "").includes("asha"))).toBe(true);
    await expectCode(searchPeople(analyst, { limit: 25, page: 1, filter: { field: "name", op: "contains", value: "asha" } }), "VALIDATION_ERROR");
  });

  it("isolates tenants", async () => {
    const outsider = await otherOrganization();
    const r = await searchPeople(outsider, { limit: 25, page: 1, filter: { field: "title", op: "contains", value: "officer" } });
    expect(r.rows).toHaveLength(0);
  });
});
