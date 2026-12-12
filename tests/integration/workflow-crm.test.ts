import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { auditLogs, crmObjectMappings, workflowRuns } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount, setAccountStatus } from "@/modules/accounts/service";
import { connectHubSpot, disconnectHubSpot } from "@/modules/crm/service";
import { setHubSpotFetch } from "@/modules/crm/hubspot";
import { activateWorkflow, createWorkflow, decideWorkflowApproval, definitionSchema, listWorkflowApprovals } from "@/modules/workflows/service";
import { seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
afterEach(() => setHubSpotFetch(undefined));
const uniq = () => Math.random().toString(36).slice(2, 8);
const def = (v: unknown) => definitionSchema.parse(v);

type Company = { id: string; properties: Record<string, string> };
let next = 9000;
/** In-memory stand-in for the HubSpot endpoints the connector uses; records every call. */
function fakeHubSpot() {
  const companies = new Map<string, Company>();
  const calls: { method: string; path: string }[] = [];
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  setHubSpotFetch(async (url, init) => {
    const path = url.replace("https://api.hubapi.com", "");
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ method, path });
    if (path.startsWith("/crm/v3/properties/companies")) return reply({ results: [{ name: "kan_fit_score" }, { name: "kan_top_signal" }] });
    if (method === "POST" && path === "/crm/v3/objects/companies/search") {
      const domain = (body!.filterGroups as { filters: { value: string }[] }[])[0]!.filters[0]!.value;
      return reply({ total: 0, results: [...companies.values()].filter((c) => c.properties.domain === domain) });
    }
    if (method === "POST" && path === "/crm/v3/objects/companies") { const c = { id: String(next++), properties: body!.properties as Record<string, string> }; companies.set(c.id, c); return reply(c, 201); }
    if (path.startsWith("/crm/v3/objects/companies?limit=")) return reply({ results: [] });
    return reply({}, 404);
  });
  return { companies, writes: () => calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/search")) };
}

async function setup() {
  const owner = await org.as("owner");
  const w = await createWorkflow(owner, { name: `CRM ${uniq()}`, trigger: "account_status_changed", maxRunsPerHour: 50, definition: def({ conditions: { toStatuses: ["former_customer"] }, actions: [{ type: "sync_to_crm" }] }) });
  await activateWorkflow(owner, w.id, {});
  const marketer = await org.as("marketer");
  const a = await createAccount(marketer, { legalName: `CRM Gate ${uniq()}`, domain: `crm-gate-${uniq()}.example`, countryCode: "IN", technologies: [] });
  await setAccountStatus(marketer, a.accountId, "former_customer", "Contract ended");
  const run = async () => (await withTenant(org.organizationId, (tx) => tx.select().from(workflowRuns).where(and(eq(workflowRuns.workflowId, w.id), eq(workflowRuns.accountId, a.accountId)))))[0]!;
  const pending = async () => (await listWorkflowApprovals(owner)).find((p) => p.workflowId === w.id && p.status === "pending");
  return { owner, w, a, run, pending };
}

describe("workflow action: send to HubSpot", () => {
  it("writes nothing until approved, then creates the company once and audits the run", async () => {
    const hs = fakeHubSpot();
    await connectHubSpot(await org.as("owner"));
    const t = await setup();
    expect((await t.run()).status).toBe("awaiting_approval");
    expect(hs.writes()).toHaveLength(0);
    const p = (await t.pending())!;
    expect(p.flags.join(" ")).toContain("HubSpot");
    await decideWorkflowApproval(await org.as("marketing_manager"), p.id, { decision: "approved", reason: "Reviewed" });
    expect((await t.run()).status).toBe("succeeded");
    expect(hs.writes()).toHaveLength(1);
    expect([...hs.companies.values()][0]!.properties).toMatchObject({ domain: expect.stringContaining("crm-gate-") });
    const [m] = await withTenant(org.organizationId, (tx) => tx.select().from(crmObjectMappings).where(eq(crmObjectMappings.accountId, t.a.accountId)));
    expect(m!.lastDirection).toBe("outbound");
    const rows = await withTenant(org.organizationId, (tx) => tx.select({ a: auditLogs.action, d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "crm.company_created")));
    expect(JSON.stringify(rows)).toContain((await t.run()).id);
    await disconnectHubSpot(await org.as("owner"));
  });

  it("does not write when rejected, and fails visibly (retryable) when HubSpot is not connected", async () => {
    const hs = fakeHubSpot();
    await connectHubSpot(await org.as("owner"));
    const rejected = await setup();
    await decideWorkflowApproval(await org.as("marketing_manager"), (await rejected.pending())!.id, { decision: "rejected", reason: "No" });
    expect(await rejected.run()).toMatchObject({ status: "cancelled", errorCode: "APPROVAL_REJECTED" });
    const later = await setup();
    await disconnectHubSpot(await org.as("owner"));
    await decideWorkflowApproval(await org.as("marketing_manager"), (await later.pending())!.id, { decision: "approved", reason: "Ok" });
    expect(["failed", "dead"]).toContain((await later.run()).status);
    expect(hs.writes()).toHaveLength(0);
  });
});
