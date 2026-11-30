import { and, eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { authAccount, authSession, authUser, users } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { auth } from "./auth";

/** Creates a login plus the application user, or returns the existing user for that email. */
export async function provisionUser(input: { email: string; name: string; password: string }): Promise<{ userId: string; created: boolean }> {
  const db = systemDb();
  const email = input.email.trim().toLowerCase();
  const [existing] = await db.select({ userId: users.id }).from(users).where(eq(users.email, email));
  if (existing) return { userId: existing.userId, created: false };
  const context = await auth().$context;
  const hash = await context.password.hash(input.password);
  return db.transaction(async (tx) => {
    const subject = randomToken();
    await tx.insert(authUser).values({ id: subject, name: input.name, email, emailVerified: true });
    await tx.insert(authAccount).values({ id: randomToken(), accountId: subject, providerId: "credential", userId: subject, password: hash });
    const [user] = await tx.insert(users).values({ authSubject: subject, email, displayName: input.name }).returning({ userId: users.id });
    return { userId: user!.userId, created: true };
  });
}

export async function revokeSessions(userId: string): Promise<void> {
  const db = systemDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (user) await db.delete(authSession).where(and(eq(authSession.userId, user.authSubject)));
}
