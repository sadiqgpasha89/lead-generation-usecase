import { and, eq, inArray } from "drizzle-orm";

/* Seeds a clearly fictional demo workspace by driving the same services the application uses. */
process.env.WORKFLOW_MODE = "inline";
const { env } = await import("@/lib/env");
const { closeDatabase, systemDb } = await import("@/db/client");
const { seedDemo } = await import("@/modules/admin/demo-seed");
const schema = await import("@/db/schema");

const e = env();
if (!e.DEMO_MODE) {
  console.error("Seeding is disabled: DEMO_MODE must be true (production also needs DEMO_DEPLOYMENT=true).");
  process.exit(1);
}
const password = process.env.DEMO_PASSWORD;
// A short, memorable password is tolerated only for the local embedded demo database.
const minimum = e.APP_ENV === "local" && !e.DATABASE_URL ? 8 : 12;
if (!password || password.length < minimum) {
  console.error(`Set DEMO_PASSWORD (${minimum}+ characters), for example by running \`npm run setup\`.`);
  process.exit(1);
}
const summary = await seedDemo(password);
const counts = await systemDb().select({ id: schema.accounts.id }).from(schema.accounts).where(and(eq(schema.accounts.organizationId, summary.organizationId), inArray(schema.accounts.status, ["prospect", "customer"])));
console.log(summary.created ? `Seeded demo workspace with ${counts.length} fictional accounts.` : "Demo workspace already exists; nothing changed.");
console.log(`Sign in as ${summary.emails.join(", ")} using DEMO_PASSWORD from .env.local.`);
await closeDatabase();
process.exit(0);
