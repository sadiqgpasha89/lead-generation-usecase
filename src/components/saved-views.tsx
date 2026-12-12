import Link from "next/link";
import type { Ctx } from "@/modules/governance/permissions";
import { listViews } from "@/modules/admin/service";
import { ApiForm } from "./client";

export async function SavedViews({ ctx, page, path, params }: { ctx: Ctx; page: "accounts" | "signals" | "leads" | "contacts" | "search_companies" | "search_people"; path: string; params: Record<string, string> }) {
  const views = await listViews(ctx, page);
  const filters = Object.fromEntries(Object.entries(params).filter(([k]) => k !== "page" && k !== "cursor"));
  const query = new URLSearchParams(filters).toString();
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-slate-600">Saved views:</span>
      {views.length ? views.map((v) => <Link key={v.id} className="btn btn-sm" href={`${path}?${v.query}`}>{v.name}</Link>) : <span className="text-slate-500">none</span>}
      {query && <ApiForm small trigger="Save current view" endpoint="views" extra={{ page, query }} fields={[{ name: "name", label: "View name", required: true }]} />}
    </div>
  );
}
