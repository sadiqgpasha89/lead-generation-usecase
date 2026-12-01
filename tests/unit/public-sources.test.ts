import { afterEach, describe, expect, it, vi } from "vitest";
import { isPublicIp, parseRobots, robotsAllows, safeGet } from "@/lib/safe-fetch";
import { boardCandidates, discoverFeedLinks, greenhouseJobs, parseFeed } from "@/modules/integrations/public-sources";

describe("address guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"])("refuses %s", (ip) => expect(isPublicIp(ip)).toBe(false));
  it.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "2606:4700:4700::1111"])("allows %s", (ip) => expect(isPublicIp(ip)).toBe(true));

  it.each([
    "http://example.com/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://localhost/",
    "https://intranet/",
    "https://printer.local/",
    "https://example.com:8443/",
    "https://user:pw@example.com/",
    "not a url",
  ])("never connects to %s", async (url) => {
    await expect(safeGet(url, { userAgent: "test" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("robots.txt", () => {
  const robots = `User-agent: *\nDisallow: /private\nAllow: /private/open\n\nUser-agent: KANGrowthEngine\nDisallow: /feed-blocked\n`;
  it("prefers the group naming our token over *", () => {
    const rules = parseRobots(robots, "KANGrowthEngine");
    expect(robotsAllows(rules, "/feed-blocked/x")).toBe(false);
    expect(robotsAllows(rules, "/private")).toBe(true);
  });
  it("applies the longest matching rule, with Allow winning ties, to the * group", () => {
    const rules = parseRobots(robots, "OtherBot");
    expect(robotsAllows(rules, "/private/a")).toBe(false);
    expect(robotsAllows(rules, "/private/open/a")).toBe(true);
    expect(robotsAllows(rules, "/news.xml")).toBe(true);
  });
  it("supports wildcards and end anchors", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /*.xml$\n", "x");
    expect(robotsAllows(rules, "/feed.xml")).toBe(false);
    expect(robotsAllows(rules, "/feed.xml?x=1")).toBe(true);
  });
  it("treats Disallow: / as blocking everything", () => expect(robotsAllows(parseRobots("User-agent: *\nDisallow: /\n", "x"), "/news")).toBe(false));
});

describe("feed parsing", () => {
  it("finds only advertised RSS/Atom links and resolves relative ones", () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" href="/news.xml"><link rel="alternate" type="text/html" href="/x"><link rel="stylesheet" href="/a.css"><link rel='alternate' type='application/atom+xml' href='http://insecure.example/a'></head>`;
    expect(discoverFeedLinks(html, "https://acme.test/")).toEqual(["https://acme.test/news.xml"]);
  });

  it("reads RSS and Atom items, decodes entities and ignores non-https links", () => {
    const rss = `<rss><channel><item><title><![CDATA[Acme &amp; Co appoints new CIO]]></title><link>https://acme.test/n/1</link><pubDate>Mon, 30 Nov 2026 09:00:00 GMT</pubDate></item><item><title>Insecure</title><link>http://acme.test/n/2</link></item></channel></rss>`;
    const atom = `<feed><entry><title>Cloud migration begins</title><link rel="alternate" href="https://acme.test/n/3"/><updated>2026-11-01T00:00:00Z</updated></entry></feed>`;
    expect(parseFeed(rss)).toEqual([{ title: "Acme & Co appoints new CIO", url: "https://acme.test/n/1", date: new Date("2026-11-30T09:00:00Z") }]);
    expect(parseFeed(atom)[0]).toMatchObject({ title: "Cloud migration begins", url: "https://acme.test/n/3" });
  });

  it("does not expand custom entities or run markup in titles", () => {
    const xml = `<!DOCTYPE x [<!ENTITY a "AAAA">]><rss><item><title>&a; <script>alert(1)</script>Hi</title><link>https://acme.test/1</link></item></rss>`;
    expect(parseFeed(xml)[0]!.title).toBe("&a; alert(1) Hi");
  });
});

describe("greenhouse job boards (stubbed network)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

  it("derives board tokens only from the company's own name and domain", () => {
    expect(boardCandidates("acme-logistics.com", "Acme Logistics Pvt Ltd")).toEqual(["acmelogistics"]);
    expect(boardCandidates("acme.com", "Zed Holdings")).toEqual(["acme", "zedholdings"]);
  });

  it("accepts a board whose published name matches and summarises roles with the board URL as source", async () => {
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith("/boards/acme")) return reply({ name: "Acme Logistics" });
      if (url.endsWith("/boards/acme/jobs")) return reply({ jobs: [{ id: 1, title: "Senior Data Engineer", updated_at: new Date().toISOString() }, { id: 2, title: "Warehouse Supervisor" }] });
      return reply({}, 404);
    });
    const out = await greenhouseJobs("acme.com", "Acme Logistics Limited");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "hiring", sourceUrl: "https://boards.greenhouse.io/acme", confidence: 0.6 });
    expect(out[0]!.summary).toContain("2 open roles");
    expect(out[0]!.summary).toContain("Senior Data Engineer");
  });

  it("rejects a board that belongs to a different company with the same token", async () => {
    vi.stubGlobal("fetch", (url: string) => (url.endsWith("/boards/acme") ? reply({ name: "Acme Bakery" }) : reply({}, 404)));
    expect(await greenhouseJobs("acme.com", "Acme Logistics")).toEqual([]);
  });

  it("returns nothing, and no error, when the company has no board", async () => {
    vi.stubGlobal("fetch", () => reply({}, 404));
    expect(await greenhouseJobs("nobody.com", "Nobody Industries")).toEqual([]);
  });
});

describe("record references", () => {
  it("gives different pages of one site different refs", async () => {
    const { urlRef } = await import("@/modules/integrations/public-data");
    expect(urlRef("https://peps.python.org/pep-0852/")).not.toBe(urlRef("https://peps.python.org/pep-0851/"));
    expect(urlRef("https://a.test/x")).toBe(urlRef("https://a.test/x"));
  });
});
