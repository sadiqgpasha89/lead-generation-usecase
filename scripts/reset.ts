import { rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { env } from "@/lib/env";

/* Local only: wipes the embedded database and workflow state, then migrates and seeds. */
const e = env();
if (e.APP_ENV !== "local" || e.DATABASE_URL) {
  console.error("db:reset only works against the local embedded database. For other databases run db:migrate and db:seed.");
  process.exit(1);
}
rmSync(e.PGLITE_DIR, { recursive: true, force: true });
for (const dir of [".workflow-data", ".next/workflow-data"]) rmSync(dir, { recursive: true, force: true });
for (const script of ["db:migrate", "db:seed"]) execFileSync("npm", ["run", "--silent", script], { stdio: "inherit" });
