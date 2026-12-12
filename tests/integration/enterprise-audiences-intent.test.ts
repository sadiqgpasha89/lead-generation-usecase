import { beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/tenant";
import { accounts } from "@/db/schema";
import { addMembers, createAudience, exportAudience, getAudience, listAudiences, refreshAudience, removeMember } from "@/modules/audiences/service";
import { computeTrend, createTopic, getAccountIntent, listTopicAccounts, recordObservations, topicAccountsQuery } from "@/modules/intent/service";
import { createAccount } from "@/modules/accounts/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);

describe("trend computation", () => {
  it("classifies new, rising, stable and declining", () => {
    expect(computeTrend(50, null)).toBe("new");
    expect(computeTrend(70, 55)).toBe("rising");
    expect(computeTrend(60, 55)).toBe("stable");
    expect(computeTrend(40, 60)).toBe("declining");
  });
});

describe("intent topics and observations", () => {
  it("records sourced observations, dedupes, resolves by domain and reports unresolved rows", async () => {
    const marketer = await org.as("marketer");
    const topic = await createTopic(marketer, { name: `FinOps ${uniq()}`, keywords: ["cloud cost"] });
    const domain = `intent-${uniq()}.example`;
    const acc = await createAccount(marketer, { legalName: `Intent Co ${uniq()}`, domain, technologies: [] });
    const day = 86_400_000;
    const early = new Date(Date.now() - 10 * day), late = new Date(Date.now() - day);
    const base = { sourceType: "licensed_provider" as const, sourceName: "Test provider" };
    const first = await recordObservations(marketer, { topicId: topic.id, observations: [
      { domain, score: 40, observedAt: early, ...base },
      { domain: `missing-${uniq()}.example`, score: 90, observedAt: late, ...base },
      { accountId: acc.accountId, score: 40, observedAt: early, ...base },
    ] });
    expect(first.recorded).toBe(1);
    expect(first.duplicates).toBe(1);
    expect(first.unresolved).toHaveLength(1);
    await recordObservations(marketer, { topicId: topic.id, observations: [{ domain, score: 75, observedAt: late, ...base }] });
    const { results } = await listTopicAccounts(marketer, topic.id, topicAccountsQuery.parse({}));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ score: 75, priorScore: 40, trend: "rising", sourceName: "Test provider" });
    expect((await listTopicAccounts(marketer, topic.id, topicAccountsQuery.parse({ trend: "declining" }))).results).toHaveLength(0);
    expect((await getAccountIntent(marketer, acc.accountId))[0]?.trend).toBe("rising");
  });

  it("rejects future observations, enforces permissions and tenant isolation", async () => {
    const marketer = await org.as("marketer");
    const topic = await createTopic(marketer, { name: `Zero trust ${uniq()}`, keywords: [] });
    const domain = `future-${uniq()}.example`;
    await createAccount(marketer, { legalName: `Future Co ${uniq()}`, domain, technologies: [] });
    const r = await recordObservations(marketer, { topicId: topic.id, observations: [{ domain, score: 50, observedAt: new Date(Date.now() + 7 * 86_400_000), sourceType: "manual_import", sourceName: "Ops" }] });
    expect(r.recorded).toBe(0);
    await expectCode(createTopic(await org.as("analyst"), { name: "Nope topic", keywords: [] }), "FORBIDDEN");
    const outsider = await otherOrganization();
    await expectCode(listTopicAccounts(outsider, topic.id, topicAccountsQuery.parse({})), "NOT_FOUND");
    await expectCode(createTopic(marketer, { name: topic.name, keywords: [] }), "CONFLICT");
  });
});

describe("audiences", () => {
  it("builds static audiences, enforces membership rules and exports with an audit trail", async () => {
    const manager = await org.as("sales_manager");
    const rows = await withTenant(org.organizationId, (tx) => tx.select({ id: accounts.id }).from(accounts).limit(3));
    const a = await createAudience(manager, { name: `Static ${uniq()}`, kind: "static", criteria: {}, accountIds: rows.slice(0, 2).map((r) => r.id) });
    expect(a.memberCount).toBe(2);
    expect((await addMembers(manager, a.id, [rows[2]!.id])).memberCount).toBe(3);
    expect((await removeMember(manager, a.id, rows[0]!.id)).memberCount).toBe(2);
    await expectCode(refreshAudience(manager, a.id), "VALIDATION_ERROR");
    await expectCode(createAudience(manager, { name: "Bad ids", kind: "static", criteria: {}, accountIds: ["00000000-0000-4000-8000-000000000000"] }), "VALIDATION_ERROR");
    const csv = await exportAudience(manager, a.id);
    expect(csv.split("\n").filter(Boolean)).toHaveLength(3);
    await expectCode(exportAudience(await org.as("sales_rep"), a.id), "FORBIDDEN");
    await expectCode(createAudience(await org.as("sales_rep"), { name: "Rep list", kind: "static", criteria: {}, accountIds: [] }), "FORBIDDEN");
    const page = await getAudience(manager, a.id, { limit: 1 });
    expect(page.members).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
  });

  it("refreshes dynamic audiences from intent criteria and tracks membership changes", async () => {
    const marketer = await org.as("marketer");
    const topic = await createTopic(marketer, { name: `Data lakehouse ${uniq()}`, keywords: [] });
    const make = async (score: number) => {
      const domain = `dyn-${uniq()}.example`;
      await createAccount(marketer, { legalName: `Dyn Co ${uniq()}`, domain, technologies: [] });
      await recordObservations(marketer, { topicId: topic.id, observations: [{ domain, score, observedAt: new Date(Date.now() - 3600_000), sourceType: "first_party", sourceName: "Site analytics" }] });
      return domain;
    };
    const hot = await make(80);
    await make(20);
    const dyn = await createAudience(marketer, { name: `Hot ${uniq()}`, kind: "dynamic", criteria: { intentTopicId: topic.id, minIntentScore: 60 }, accountIds: [] });
    expect(dyn.memberCount).toBe(1);
    const noChange = await refreshAudience(marketer, dyn.id);
    expect(noChange).toMatchObject({ added: 0, removed: 0 });
    const later = await make(95);
    expect(await refreshAudience(marketer, dyn.id)).toMatchObject({ added: 1, removed: 0, memberCount: 2 });
    await recordObservations(marketer, { topicId: topic.id, observations: [{ domain: hot, score: 10, observedAt: new Date(), sourceType: "first_party", sourceName: "Site analytics" }] });
    expect(await refreshAudience(marketer, dyn.id)).toMatchObject({ added: 0, removed: 1, memberCount: 1 });
    const detail = await getAudience(marketer, dyn.id);
    expect(detail.audience.version).toBe(3);
    expect(detail.members.map((m) => m.domain)).toEqual([later]);
    await expectCode(createAudience(marketer, { name: `Empty ${uniq()}`, kind: "dynamic", criteria: {}, accountIds: [] }), "VALIDATION_ERROR");
    await expectCode(createAudience(marketer, { name: `BadTopic ${uniq()}`, kind: "dynamic", criteria: { intentTopicId: "00000000-0000-4000-8000-000000000000" }, accountIds: [] }), "VALIDATION_ERROR");
  });

  it("isolates audiences between tenants", async () => {
    const manager = await org.as("sales_manager");
    const a = await createAudience(manager, { name: `Private ${uniq()}`, kind: "static", criteria: {}, accountIds: [] });
    const outsider = await otherOrganization();
    expect((await listAudiences(outsider)).some((x) => x.id === a.id)).toBe(false);
    await expectCode(getAudience(outsider, a.id), "NOT_FOUND");
    await expectCode(refreshAudience(outsider, a.id), "NOT_FOUND");
  });
});
