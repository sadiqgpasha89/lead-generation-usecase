import { sql } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { configurationProblems } from "@/lib/env";
import { log } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "cache-control": "no-store" };
  if (configurationProblems().length) {
    log.error("readiness check failed", { reason: "configuration_incomplete" });
    return Response.json({ status: "not_ready", reason: "configuration_incomplete" }, { status: 503, headers });
  }
  try {
    await systemDb().execute(sql`select 1 from organizations limit 1`);
    return Response.json({ status: "ready" }, { headers });
  } catch (error) {
    log.error("readiness check failed", { errorName: (error as Error).name });
    return Response.json({ status: "not_ready", reason: "database_unavailable" }, { status: 503, headers });
  }
}
