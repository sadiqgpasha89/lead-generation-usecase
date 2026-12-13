import { eq, inArray } from "drizzle-orm";

/* Preview/local only: sets the credential password of the fictional demo users to DEMO_PASSWORD. */
const { env } = await import("@/lib/env");
const { closeDatabase, systemDb } = await import("@/db/client");
const { authAccount, authSession, users } = await import("@/db/schema");
const { auth } = await import("@/modules/auth/auth");
const { demoEmail } = await import("@/modules/admin/demo-seed");

const e = env();
if (!e.DEMO_MODE || (e.APP_ENV === "production" && !e.DEMO_DEPLOYMENT)) { console.error("Demo password reset needs DEMO_MODE=true, and in production also DEMO_DEPLOYMENT=true."); process.exit(1); }
const password = process.env.DEMO_PASSWORD;
if (!password || password.length < 12) { console.error("Set DEMO_PASSWORD (12+ characters)."); process.exit(1); }
const db = systemDb();
const emails = (["owner", "marketing_manager", "marketer", "sales_manager", "sales_rep", "analyst", "auditor"] as const).map((r) => demoEmail(r));
const rows = await db.select({ subject: users.authSubject }).from(users).where(inArray(users.email, emails));
const hash = await (await auth().$context).password.hash(password);
for (const r of rows) {
  await db.update(authAccount).set({ password: hash }).where(eq(authAccount.userId, r.subject));
  await db.delete(authSession).where(eq(authSession.userId, r.subject));
}
console.log(`Reset the password for ${rows.length} demo users.`);
await closeDatabase();
process.exit(0);
