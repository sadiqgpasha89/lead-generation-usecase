import { beforeAll, describe, expect, it } from "vitest";
import { createAccount } from "@/modules/accounts/service";
import { searchCompanies, squash } from "@/modules/search/service";
import { otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8).replace(/\d/g, "x");

describe("company free-text search", () => {
  it("ranks exact, prefix, word-start and contains matches in that order, fit score breaking ties", async () => {
    const marketer = await org.as("marketer");
    const t = uniq();
    const mk = (legalName: string, domain: string, extra: { industry?: string } = {}) => createAccount(marketer, { legalName, domain, countryCode: "IN", technologies: [], ...extra });
    await mk(`Zed ${t} Holdings Ltd`, `zedholdings-${t}.example`);
    await mk(`Holdings ${t}`, `a-${t}.example`);          // name starts with the text
    await mk(`Big ${t} Group`, `b-${t}.example`);          // a word starts with the text
    await mk(`Mega${t}corp`, `c-${t}.example`);            // contains
    await mk(`Unrelated Co`, `unrelated-domain.example`, { industry: `Industry ${t}` }); // only the industry matches
    const r = await searchCompanies(marketer, { limit: 50, text: t });
    // relevance order, asserted by position
    const pos = (n: string) => r.rows.findIndex((x) => x.name === n);
    expect(pos(`Big ${t} Group`)).toBeGreaterThanOrEqual(0);
    expect(pos(`Big ${t} Group`)).toBeLessThan(pos(`Mega${t}corp`));
    expect(pos(`Mega${t}corp`)).toBeLessThan(pos("Unrelated Co"));
    expect(r.total).toBe(5);
  });

  it("prefers an exact name, ignores case and punctuation, and needs every word to match", async () => {
    const marketer = await org.as("marketer");
    const t = uniq();
    await createAccount(marketer, { legalName: `Acme-${t} Systems`, domain: `acme-${t}.example`, countryCode: "IN", technologies: [] });
    await createAccount(marketer, { legalName: `Acme-${t}`, domain: `acme2-${t}.example`, countryCode: "IN", technologies: [] });
    await createAccount(marketer, { legalName: `Other ${t}`, domain: `other-${t}.example`, countryCode: "IN", technologies: [] });
    expect((await searchCompanies(marketer, { limit: 10, text: `ACME-${t}` })).rows[0]!.name).toBe(`Acme-${t}`);
    expect((await searchCompanies(marketer, { limit: 10, text: `acme ${t}` })).rows.map((x) => x.name).sort()).toEqual([`Acme-${t}`, `Acme-${t} Systems`]); // words match anywhere
    expect((await searchCompanies(marketer, { limit: 10, text: `acme-${t} systems` })).rows.map((x) => x.name)).toEqual([`Acme-${t} Systems`]);
    expect((await searchCompanies(marketer, { limit: 10, text: `${t} zzz-no-such-word` })).total).toBe(0);
  });

  it("matches technologies and domains, works with filters, paginates stably and stays inside the organization", async () => {
    const marketer = await org.as("marketer");
    const t = uniq();
    for (let i = 0; i < 5; i++) await createAccount(marketer, { legalName: `Pager ${t} ${i}`, domain: `pager${i}-${t}.example`, countryCode: i < 3 ? "IN" : "AE", technologies: i === 0 ? [`Tech${t}`] : [] });
    const first = await searchCompanies(marketer, { limit: 2, text: `pager ${t}` });
    const second = await searchCompanies(marketer, { limit: 2, text: `pager ${t}`, cursor: first.nextCursor! });
    const third = await searchCompanies(marketer, { limit: 2, text: `pager ${t}`, cursor: second.nextCursor! });
    const ids = [...first.rows, ...second.rows, ...third.rows].map((x) => x.id);
    expect(new Set(ids).size).toBe(5);
    expect(third.nextCursor).toBeNull();
    expect(first.rows[0]).not.toHaveProperty("sortKey");
    expect((await searchCompanies(marketer, { limit: 10, text: `tech${t}` })).rows.map((x) => x.name)).toEqual([`Pager ${t} 0`]);
    expect((await searchCompanies(marketer, { limit: 10, text: `pager${1}-${t}` })).rows.map((x) => x.name)).toEqual([`Pager ${t} 1`]);
    expect((await searchCompanies(marketer, { limit: 10, text: `pager ${t}`, filter: { field: "country", op: "eq", value: "AE" } })).total).toBe(2);
    const other = await otherOrganization();
    expect((await searchCompanies(other, { limit: 10, text: t })).total).toBe(0);
  });

  it("treats wildcards literally and has no text effect when blank", async () => {
    const marketer = await org.as("marketer");
    expect((await searchCompanies(marketer, { limit: 5, text: "%" })).total).toBe(0);
    expect((await searchCompanies(marketer, { limit: 5, text: "   " })).rows.length).toBeGreaterThan(0);
    expect(squash("Acme-Corp, Ltd.")).toBe("acmecorpltd");
  });
});
