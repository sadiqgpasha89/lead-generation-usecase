import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { agentRuns } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount } from "@/modules/accounts/service";
import { createAudience } from "@/modules/audiences/service";
import { askMany, askManyInput, MAX_ACCOUNTS, selectEvidence, type Evidence } from "@/modules/assistant/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);
async function accounts(n: number) {
  const m = await org.as("marketer");
  const tag = uniq();
  const out = [];
  for (let i = 0; i < n; i++) out.push(await createAccount(m, { legalName: `Multi${i} ${tag}`, domain: `multi${i}-${tag}.example`, industry: `Industry ${tag}`, countryCode: "IN", technologies: [] }));
  return out.map((a) => a.accountId);
}

describe("several-account assistant", () => {
  it("returns only cited statements, namespaced per account, and records one agent run", async () => {
    const ids = await accounts(3);
    const r = await askMany(await org.as("owner"), { accountIds: ids, question: "Which account looks most active?" });
    expect(r.companies).toHaveLength(3);
    expect(r.statements.length).toBeGreaterThan(0);
    for (const s of r.statements) {
      if (s.status !== "unknown") expect(s.citations.length).toBeGreaterThan(0);
      for (const c of s.citations) expect(c.id).toMatch(/^a[1-3]:/);
    }
    const [run] = await withTenant(org.organizationId, (tx) => tx.select().from(agentRuns).where(eq(agentRuns.id, r.runId)));
    expect(run).toMatchObject({ workflowName: "multi-account-assistant", status: "succeeded", promptVersion: "context-qa-multi-v1" });
    expect(JSON.stringify(run!.inputSummary)).not.toContain("most active");
  });

  it("reads an audience, caps it at eight accounts and says how many were left out", async () => {
    const ids = await accounts(10);
    const aud = await createAudience(await org.as("marketer"), { name: `Big ${uniq()}`, kind: "static", criteria: {}, accountIds: ids });
    const r = await askMany(await org.as("owner"), { audienceId: aud.id, question: "Summarise these accounts" });
    expect(r.considered).toBe(MAX_ACCOUNTS);
    expect(r.totalInAudience).toBe(10);
    expect(r.evidenceCount).toBeLessThanOrEqual(60);
  });

  it("enforces permission, organization boundaries and input rules", async () => {
    const ids = await accounts(2);
    await expectCode(askMany(await org.as("auditor"), { accountIds: ids, question: "Anything?" }), "FORBIDDEN");
    const other = await otherOrganization();
    await expectCode(askMany(other, { accountIds: ids, question: "Anything?" }), "NOT_FOUND");
    expect(askManyInput.safeParse({ accountIds: ids, audienceId: "7b0e6a4e-6a52-4a6e-9a6e-1a2b3c4d5e6f", question: "Both?" }).success).toBe(false);
    expect(askManyInput.safeParse({ accountIds: [ids[0]], question: "One account" }).success).toBe(false);
    await expectCode(askMany(await org.as("owner"), { accountIds: [ids[0]!, ids[0]!], question: "Same twice" }), "VALIDATION_ERROR");
  });

  it("keeps the evidence most likely to matter when trimming", () => {
    const e = (id: string, kind: string): Evidence => ({ id, kind, source: "s", asOf: null, text: "t" });
    const kept = selectEvidence([e("f1", "fact"), e("i1", "intent"), e("s1", "signal"), e("p", "profile"), e("sc", "score")], 3);
    expect(kept.map((x) => x.id)).toEqual(["p", "sc", "s1"]);
  });
});
