import Link from "next/link";
import { AutoRefresh } from "@/components/client";
import { Card, dateTime, Filters, human, PageHeader, Select, Status, Table } from "@/components/ui";
import { runStatusEnum } from "@/db/schema";
import { flatParams, load, pageSession, type SearchParams } from "@/lib/page";
import { AGENTS as CORE_AGENTS, contextAnswerAgent } from "@/modules/agents/definitions";
import { listRuns } from "@/modules/agents/runtime";

export const metadata = { title: "Agent Runs" };

export default async function Agents({ searchParams }: { searchParams: SearchParams }) {
  const { ctx } = await pageSession();
  const p = await flatParams(searchParams);
  const rows = await load(listRuns(ctx, p.status));
  return (
    <>
      <PageHeader title="Agent Control Center" description="Bounded agents invoked by deterministic workflows. They cannot send messages, change scores or grant permission." />
      <AutoRefresh active={rows.some((r) => ["queued", "running"].includes(r.run.status))} />
      <Filters action="/app/agents"><Select name="status" label="State" value={p.status} options={runStatusEnum.enumValues.map((s) => [s, human(s)])} /></Filters>
      <div className="space-y-4">
        <Card title="Runs (latest 100)">
          <Table caption="Runs" head={["Workflow", "State", "Started by", "Model", "Tokens", "Cost (USD)", "Attempt", "Created"]} rows={rows.map(({ run: r, initiator }) => [
            <Link key="l" className="link" href={`/app/agents/runs/${r.id}`}>{r.workflowName}</Link>, <Status key="s" value={r.status} />, initiator ?? "System", r.model ?? "No model step", r.tokenUsage.input + r.tokenUsage.output, r.estimatedCost.toFixed(4), r.attempt, dateTime(r.createdAt),
          ])} />
        </Card>
        <Card title="Registered agents">
          <Table caption="Agents" head={["Agent", "Purpose", "May read", "Forbidden", "Prompt", "Limit"]} rows={[...CORE_AGENTS, contextAnswerAgent].map((a) => [<span key="n"><strong>{a.name}</strong><span className="block text-xs">{a.id} v{a.version}</span></span>, a.purpose, a.reads.join(", "), a.forbidden.join("; "), a.promptVersion, `${a.maxTokens} tokens, ${a.timeoutMs / 1000}s`])} />
        </Card>
      </div>
    </>
  );
}
