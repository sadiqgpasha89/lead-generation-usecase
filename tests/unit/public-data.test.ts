import { describe, expect, it, vi, afterEach } from "vitest";
import { bandMatches, classifyHeadline, gdeltHeadlines, employeeBand, latestEmployees, namesCompany, parseSeenDate, pickDomain, safeTerm, wikidataSearch } from "@/modules/integrations/public-data";

describe("public data helpers", () => {
  it.each([
    ["Acme Logistics wins tender to run national freight network", "procurement_rfp"],
    ["Acme raises $40 million in Series C funding", "funding"],
    ["Acme appoints new CIO to lead technology", "leadership_change"],
    ["Acme begins cloud migration of its data warehouse to Azure", "cloud_migration"],
    ["Acme kicks off digital transformation and ERP rollout", "technology_modernization"],
    ["Acme is hiring 500 engineers", "hiring"],
    ["Acme opens new warehouse in Pune", "expansion"],
    ["Acme chairman speaks at annual dinner", "news"],
  ])("classifies %s", (title, kind) => expect(classifyHeadline(title)).toBe(kind));

  it("maps headcount to bands and keeps unknown headcount instead of excluding it", () => {
    expect([30, 150, 400, 900, 3000, 8000, 50_000].map(employeeBand)).toEqual(["1-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"]);
    expect(employeeBand(undefined)).toBe("");
    expect(bandMatches("", ["501-1000"])).toBe(true);
    expect(bandMatches("1001-5000", ["501-1000"])).toBe(false);
    expect(bandMatches("501-1000", ["501-1000"])).toBe(true);
  });

  it("only accepts headlines that name the company", () => {
    expect(namesCompany("Infosys opens new campus", "Infosys Limited")).toBe(true);
    expect(namesCompany("Tech giants open campuses", "Infosys Limited")).toBe(false);
    expect(namesCompany("anything", "Co")).toBe(false);
  });

  it("strips search-expression characters from user text", () => {
    expect(safeTerm('logistics" haswbstatement:P31=Q5 | (x)')).toBe("logistics haswbstatement P31 Q5 x");
    expect(safeTerm("Ünïcode & Co-op")).toBe("Ünïcode & Co-op");
  });

  it("parses GDELT dates and picks the latest headcount and shortest website", () => {
    expect(parseSeenDate("20261201T120000Z")?.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect(parseSeenDate("garbage")).toBeNull();
    const e = {
      id: "Q1",
      claims: {
        P1128: [
          { mainsnak: { datavalue: { value: { amount: "+900" } } }, qualifiers: { P585: [{ datavalue: { value: { time: "+2019-01-01T00:00:00Z" } } }] } },
          { mainsnak: { datavalue: { value: { amount: "+1200" } } }, qualifiers: { P585: [{ datavalue: { value: { time: "+2023-01-01T00:00:00Z" } } }] } },
        ],
        P856: [{ mainsnak: { datavalue: { value: "https://www.acme.example/in/en" } } }, { mainsnak: { datavalue: { value: "https://www.acme.example/" } } }],
      },
    };
    expect(latestEmployees(e)).toBe(1200);
    expect(pickDomain(e)).toBe("acme.example");
  });
});

describe("wikidata search parsing (stubbed network)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

  it("builds companies only from entities that have a name and a website, skips people, and keeps its source id", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      calls.push(url);
      if (url.includes("list=search")) return respond({ query: { search: [{ title: "Q10" }, { title: "Q11" }, { title: "Q12" }] } });
      if (url.includes("ids=Q452")) return respond({ entities: { Q452: { id: "Q452", labels: { en: { value: "logistics" } } } } });
      return respond({ entities: {
        Q10: { id: "Q10", labels: { en: { value: "Real Freight Ltd" } }, claims: { P856: [{ mainsnak: { datavalue: { value: "https://realfreight.in/" } } }], P452: [{ mainsnak: { datavalue: { value: { id: "Q452" } } } }], P1128: [{ mainsnak: { datavalue: { value: { amount: "+2500" } } } }] } },
        Q11: { id: "Q11", labels: { en: { value: "A Person" } }, claims: { P856: [{ mainsnak: { datavalue: { value: "https://person.example/" } } }], P31: [{ mainsnak: { datavalue: { value: { id: "Q5" } } } }] } },
        Q12: { id: "Q12", labels: { en: { value: "No Website Co" } }, claims: {} },
      } });
    });
    const out = await wikidataSearch({ markets: ["IN"], industries: ["Logistics"] }, 5);
    expect(out).toEqual([{ ref: "wikidata:Q10", legalName: "Real Freight Ltd", domain: "realfreight.in", countryCode: "IN", industry: "Logistics", employeeBand: "1001-5000", technologies: [] }]);
    expect(calls[0]).toContain("haswbstatement%3AP17%3DQ668");
    expect(await wikidataSearch({ markets: ["ZZ"], industries: [] }, 5)).toEqual([]);
  });
});

describe("gdelt headline parsing (stubbed network)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps only headlines naming the company, classifies them, and never copies article text", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ articles: [
      { url: "https://news.example.com/a", title: "Acme Freight raises $30 million in Series B funding", seendate: "20261125T080000Z", domain: "news.example.com" },
      { url: "https://news.example.com/b", title: "Unrelated company opens new office", seendate: "20261124T080000Z", domain: "news.example.com" },
      { url: "https://news.example.com/a", title: "Acme Freight raises $30 million in Series B funding", seendate: "20261125T080000Z", domain: "news.example.com" },
      { url: "javascript:alert(1)", title: "Acme Freight appoints new CTO", seendate: "20261125T080000Z" },
    ] }), { status: 200 })));
    const items = await gdeltHeadlines("acmefreight.example", "Acme Freight Pvt Ltd");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "funding", sourceName: "news.example.com", sourceUrl: "https://news.example.com/a", confidence: 0.5 });
    expect(items[0]!.summary).toBe("Acme Freight raises $30 million in Series B funding");
  });

  it("treats a plain-text rate-limit reply as an outage rather than as 'no news'", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("Please limit requests to one every 5 seconds.", { status: 200 })));
    await expect(gdeltHeadlines("x.example", "Some Company")).rejects.toThrow();
  }, 60_000);
});
