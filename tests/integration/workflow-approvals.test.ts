import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { accounts, approvals, auditLogs, workflowRuns } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount, setAccountStatus } from "@/modules/accounts/service";
import { activateWorkflow, createWorkflow, decideWorkflowApproval, definitionSchema, dryRun, expireWorkflowApprovals, listWorkflowApprovals, pauseWorkflow } from "@/modules/workflows/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);
const def = (v: unknown) => definitionSchema.parse(v);

async function setup(actions: unknown[] = [{ type: "change_status", toStatus: "archived" }]) {
  const owner = await org.as("owner");
  const w = await createWorkflow(owner, { name: `Approve ${uniq()}`, trigger: "account_status_changed", maxRunsPerHour: 50, definition: def({ conditions: { toStatuses: ["former_customer"] }, actions }) });
  await activateWorkflow(owner, w.id, {});
  const marketer = await org.as("marketer");
  const a = await createAccount(marketer, { legalName: `Gate ${uniq()}`, domain: `gate-${uniq()}.example`, countryCode: "IN", technologies: [] });
  await setAccountStatus(marketer, a.accountId, "former_customer", "Contract ended");
  const run = async () => (await withTenant(org.organizationId, (tx) => tx.select().from(workflowRuns).where(and(eq(workflowRuns.workflowId, w.id), eq(workflowRuns.accountId, a.accountId)))))[0]!;
  const status = async () => (await withTenant(org.organizationId, (tx) => tx.select({ s: accounts.status }).from(accounts).where(eq(accounts.id, a.accountId))))[0]!.s;
  const pending = async () => (await listWorkflowApprovals(owner)).find((p) => p.accountId === a.accountId && p.workflowId === w.id && p.status === "pending");
  return { owner, w, a, run, status, pending };
}

describe("workflow actions that need approval", () => {
  it("waits for a decision, changes nothing meanwhile, then runs once approved", async () => {
    const t = await setup();
    expect((await t.run()).status).toBe("awaiting_approval");
    expect(await t.status()).toBe("former_customer");
    const p = (await t.pending())!;
    expect(p.flags.join(" ")).toContain("needs approval");
    const approver = await org.as("marketing_manager");
    await decideWorkflowApproval(approver, p.id, { decision: "approved", reason: "Confirmed with account owner" });
    expect((await t.run()).status).toBe("succeeded");
    expect(await t.status()).toBe("archived");
    const actions = (await withTenant(org.organizationId, (tx) => tx.select({ a: auditLogs.action }).from(auditLogs))).map((x) => x.a);
    expect(actions).toEqual(expect.arrayContaining(["workflow.approval_requested", "workflow.action_approved", "workflow.account_status_changed"]));
    await expectCode(decideWorkflowApproval(approver, p.id, { decision: "approved", reason: "Again" }), "CONFLICT");
  });

  it("cancels the run and leaves the account alone when rejected", async () => {
    const t = await setup();
    const p = (await t.pending())!;
    await decideWorkflowApproval(await org.as("marketing_manager"), p.id, { decision: "rejected", reason: "Not ready" });
    expect(await t.run()).toMatchObject({ status: "cancelled", errorCode: "APPROVAL_REJECTED" });
    expect(await t.status()).toBe("former_customer");
  });

  it("enforces who may decide: not the activator, not without permission, not from another organization", async () => {
    const t = await setup();
    const p = (await t.pending())!;
    await expectCode(decideWorkflowApproval(t.owner, p.id, { decision: "approved", reason: "My own rule" }), "FORBIDDEN"); // activated by the owner
    await expectCode(decideWorkflowApproval(await org.as("marketer"), p.id, { decision: "approved", reason: "No permission" }), "FORBIDDEN");
    await expectCode(decideWorkflowApproval(await otherOrganization(), p.id, { decision: "approved", reason: "Wrong org" }), "NOT_FOUND");
    expect((await t.run()).status).toBe("awaiting_approval");
  });

  it("voids the approval when the account changed after the request", async () => {
    const t = await setup();
    const p = (await t.pending())!;
    await setAccountStatus(await org.as("marketer"), t.a.accountId, "prospect", "Re-engaged");
    await expectCode(decideWorkflowApproval(await org.as("marketing_manager"), p.id, { decision: "approved", reason: "Late" }), "APPROVAL_REQUIRED");
    expect(await t.run()).toMatchObject({ status: "cancelled", errorCode: "APPROVAL_STALE" });
    expect(await t.status()).toBe("prospect");
    const [row] = await withTenant(org.organizationId, (tx) => tx.select({ s: approvals.status }).from(approvals).where(eq(approvals.id, p.id)));
    expect(row!.s).toBe("stale");
  });

  it("expires undecided requests and cancels their runs", async () => {
    const t = await setup();
    const p = (await t.pending())!;
    await withTenant(org.organizationId, (tx) => tx.update(approvals).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(approvals.id, p.id)));
    expect(await expireWorkflowApprovals(org.organizationId)).toBeGreaterThanOrEqual(1);
    expect(await t.run()).toMatchObject({ status: "cancelled", errorCode: "APPROVAL_EXPIRED" });
    await expectCode(decideWorkflowApproval(await org.as("marketing_manager"), p.id, { decision: "approved", reason: "Too late" }), "CONFLICT");
  });

  it("does not run an approved action if the workflow was paused meanwhile, and runs earlier actions before the gate", async () => {
    const t = await setup([{ type: "create_task", title: "Review win-back", assignTo: "unassigned" }, { type: "change_status", toStatus: "archived" }]);
    const p = (await t.pending())!;
    expect((await t.run()).results.map((r) => r.status)).toEqual(["done", "skipped"]);
    await pauseWorkflow(t.owner, t.w.id);
    await decideWorkflowApproval(await org.as("marketing_manager"), p.id, { decision: "approved", reason: "Ok" });
    expect(await t.run()).toMatchObject({ status: "cancelled", errorCode: "WORKFLOW_NOT_ACTIVE" });
    expect(await t.status()).toBe("former_customer");
  });

  it("is labelled in dry runs and rejects unsupported target statuses", async () => {
    const t = await setup();
    const r = await dryRun(t.owner, t.w.id, { accountId: t.a.accountId, toStatus: "former_customer" });
    expect(r.wouldRun.join(" ")).toContain("needs approval");
    expect(() => def({ conditions: {}, actions: [{ type: "change_status", toStatus: "customer" }] })).toThrow();
  });
});
