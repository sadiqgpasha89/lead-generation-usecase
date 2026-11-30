import { sql } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { log } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await systemDb().execute(sql`select 1 from organizations limit 1`);
    return Response.json({ status: "ready" });
  } catch (error) {
    log.error("readiness check failed", { errorName: (error as Error).name });
    return Response.json({ status: "not_ready" }, { status: 503 });
  }
}
