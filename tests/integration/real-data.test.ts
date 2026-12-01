import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { accounts, contacts, signals } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { CONTACT_CSV_HELP, importContacts, importSignals, SIGNAL_CSV_HELP } from "@/modules/imports/csv-import";
import { expectCode, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });

describe("real data: contact CSV import", () => {
  const header = "company_domain,full_name,email,job_title,country,source,verification\n";

  it("requires provenance, rejects personal email and unknown companies, and never accepts 'verified'", async () => {
    const ctx = await org.as("marketer");
    const csv = header
      + "aravalifreight.example,Real Person,real.person@aravalifreight.example,Head of Data,IN,CRM export 2026-12-01,verified\n"
      + "aravalifreight.example,No Source,no.source@aravalifreight.example,CIO,IN,,\n"
      + "aravalifreight.example,Gmail User,someone@gmail.com,CIO,IN,Trade fair list 2026,\n"
      + "unknown-company.example,Lost Person,lost@unknown-company.example,CIO,IN,Trade fair list 2026,\n";
    const preview = await importContacts(ctx, csv, false);
    expect(preview).toMatchObject({ total: 4, inserted: 1, rejected: 3, committed: false });
    expect(preview.errors.map((e) => e.message).join(" ")).toMatch(/source is required/);
    expect(preview.errors.map((e) => e.message).join(" ")).toMatch(/personal email/);
    expect(preview.errors.map((e) => e.message).join(" ")).toMatch(/No account with domain/);
    expect(await systemDb().$count(contacts, eq(contacts.businessEmail, "real.person@aravalifreight.example"))).toBe(0); // preview wrote nothing

    expect(await importContacts(ctx, csv, true)).toMatchObject({ inserted: 1, committed: true });
    const [c] = await systemDb().select().from(contacts).where(eq(contacts.businessEmail, "real.person@aravalifreight.example"));
    expect(c!.verificationStatus).toBe("unverified"); // "verified" in a file is not trusted
    expect(await importContacts(ctx, csv, true)).toMatchObject({ inserted: 0, duplicates: 1 });
  });

  it("accepts provider_reported when the file says so, and is restricted by permission", async () => {
    const ctx = await org.as("marketer");
    await importContacts(ctx, `${header}aravalifreight.example,Second Person,second.person@aravalifreight.example,CTO,IN,Licensed export Dec 2026,provider_reported\n`, true);
    const [c] = await systemDb().select().from(contacts).where(eq(contacts.businessEmail, "second.person@aravalifreight.example"));
    expect(c!.verificationStatus).toBe("provider_reported");
    await expectCode(importContacts(await org.as("auditor"), `${header}x.example,A B,a@x.example,CIO,IN,Some source here,\n`, true), "FORBIDDEN");
    expect(CONTACT_CSV_HELP).toContain("source");
  });
});

describe("real data: signal CSV import", () => {
  const header = "company_domain,type,title,summary,source_name,source_url,published,services\n";

  it("needs a source URL, a date and a service, and lands in the review queue", async () => {
    const ctx = await org.as("marketer");
    const row = (over: Partial<Record<string, string>> = {}) => {
      const v = { d: "aravalifreight.example", type: "hiring", title: "Acme hiring data engineers", summary: "Public job listings show several data engineering roles.", src: "Company careers page", url: "https://careers.example/jobs/1", pub: "2026-11-20", svc: "data-analytics", ...over };
      return `${v.d},${v.type},${v.title},"${v.summary}",${v.src},${v.url},${v.pub},${v.svc}\n`;
    };
    const csv = header + row() + row({ url: "not-a-url" }) + row({ svc: "nonexistent" }) + row({ pub: "2999-01-01" }) + row({ type: "gossip" });
    const preview = await importSignals(ctx, csv, false);
    expect(preview).toMatchObject({ total: 5, inserted: 1, rejected: 4 });
    expect(await importSignals(ctx, csv, true)).toMatchObject({ inserted: 1 });
    const [acc] = await withTenant(org.organizationId, (tx) => tx.select().from(accounts).where(eq(accounts.primaryDomain, "aravalifreight.example")));
    const rows = await systemDb().select().from(signals).where(and(eq(signals.accountId, acc!.id), eq(signals.title, "Acme hiring data engineers")));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("pending_review");
    expect(await importSignals(ctx, csv, true)).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(SIGNAL_CSV_HELP).toContain("source_url");
  });
});
