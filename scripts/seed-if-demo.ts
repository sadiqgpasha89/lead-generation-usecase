import { execFileSync } from "node:child_process";

/* Build-time step for Vercel Preview: loads the fictional demo workspace once, only where demo mode is explicitly on. */
if (process.env.DEMO_MODE !== "true" || process.env.VERCEL_ENV === "production") {
  console.log("Demo seed skipped (DEMO_MODE is not true, or this is production).");
} else {
  process.env.DATABASE_URL = process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  execFileSync("npx", ["tsx", "scripts/seed.ts"], { stdio: "inherit", env: process.env });
}
