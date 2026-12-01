import { and, eq } from "drizzle-orm";

/* Creates the six service lines from the project plan as DRAFTS with no claims, so the owner can fill them in. */
const slug = process.env.ORG_SLUG;
if (!slug) {
  console.error("Set ORG_SLUG.");
  process.exit(1);
}
const { closeDatabase, systemDb } = await import("@/db/client");
const { memberships, organizations, users } = await import("@/db/schema");
const { saveService } = await import("@/modules/catalogue/service");

const db = systemDb();
const [org] = await db.select().from(organizations).where(eq(organizations.slug, slug));
if (!org) {
  console.error("Organization not found.");
  process.exit(1);
}
const [owner] = await db.select({ userId: users.id }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(and(eq(memberships.organizationId, org.id), eq(memberships.role, "owner")));
const ctx = { organizationId: org.id, userId: owner!.userId, role: "owner" as const, requestId: "starter-catalogue" };
const LINES: [string, string][] = [
  ["data-analytics", "Data & Analytics"], ["cloud-analytics", "Cloud Analytics"], ["staff-augmentation", "Staff Augmentation"],
  ["application-services", "Application Services"], ["hr-tech", "HR Tech Solution"], ["business-solutions", "Business Solutions"],
];
let created = 0;
for (const [code, name] of LINES) {
  try {
    await saveService(ctx, {
      code, name, description: `Draft service line (taxonomy taken from the project plan). Describe it accurately, then add only claims the service owner can substantiate.`,
      valuePropositions: [], industries: [], personas: [], geographies: [], restrictions: [], claims: [], prohibitedClaims: [],
    });
    created++;
  } catch (error) {
    if (!(error instanceof Error && /already exists/.test(error.message))) throw error;
  }
}
console.log(`${created} draft service line(s) created. Add descriptions and claims under Knowledge Base, then approve them.`);
await closeDatabase();
process.exit(0);
