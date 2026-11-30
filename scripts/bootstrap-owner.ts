import { eq } from "drizzle-orm";

/*
 * Creates the first organization and owner in a new environment. Values come from the environment only:
 * BOOTSTRAP_ORG_NAME, BOOTSTRAP_ORG_SLUG, BOOTSTRAP_OWNER_EMAIL, BOOTSTRAP_OWNER_NAME, BOOTSTRAP_OWNER_PASSWORD.
 * The new organization starts with outbound paused, no enabled market and an unverified sender.
 */
const { closeDatabase, systemDb } = await import("@/db/client");
const { memberships, organizations } = await import("@/db/schema");
const { provisionUser } = await import("@/modules/auth/accounts");

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Set ${name}.`);
    process.exit(1);
  }
  return value;
};
const name = required("BOOTSTRAP_ORG_NAME");
const slug = required("BOOTSTRAP_ORG_SLUG");
const email = required("BOOTSTRAP_OWNER_EMAIL");
const ownerName = required("BOOTSTRAP_OWNER_NAME");
const password = required("BOOTSTRAP_OWNER_PASSWORD");
if (password.length < 12) {
  console.error("BOOTSTRAP_OWNER_PASSWORD must be at least 12 characters.");
  process.exit(1);
}
const db = systemDb();
const [existing] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, slug));
if (existing) console.log("Organization already exists; nothing changed.");
else {
  const [org] = await db.insert(organizations).values({
    name, slug,
    settings: {
      demo: false, outboundPaused: true, outboundPauseReason: "Initial setup: launch approval pending", allowSelfApproval: false, dailySendCap: 20, contactFrequencyCapPerWeek: 2,
      allowedMarkets: [], senderName: name, senderEmail: "not-configured@invalid.example", senderVerified: false, postalFooter: "", replyRetentionDays: 180,
    },
  }).returning({ id: organizations.id });
  const { userId } = await provisionUser({ email, name: ownerName, password });
  await db.insert(memberships).values({ organizationId: org!.id, userId, role: "owner" });
  console.log("Organization and owner created. Outbound is paused.");
}
await closeDatabase();
process.exit(0);
