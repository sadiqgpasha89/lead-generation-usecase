import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { systemDb } from "@/db/client";
import { authEvents, authSession, users } from "@/db/schema";
import { demoEmail } from "@/modules/admin/demo-seed";
import { auth } from "@/modules/auth/auth";
import { networkPrefix } from "@/modules/auth/events";
import { resolveSession } from "@/modules/auth/context";
import { DEFAULT_POLICY, setPolicy } from "@/modules/auth/policy";
import { issueSessionCookie } from "@/modules/auth/session";
import { exportSecurityEvents, eventsQuery, listSecurityEvents, recentFailures } from "@/modules/security/events";
import { expectCode, otherOrganization, PASSWORD, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const q = (extra: Record<string, unknown> = {}) => eventsQuery.parse({ days: 1, limit: 200, ...extra });
const wrong = (email: string) => auth().api.signInEmail({ body: { email, password: "definitely-wrong-password" } }).catch(() => undefined);

describe("sign-in events", () => {
  it("records failed sign-ins for members, attributed and without the address", async () => {
    const owner = await org.as("owner");
    const email = demoEmail("analyst");
    await wrong(email);
    const { events } = await listSecurityEvents(owner, q({ category: "signin" }));
    expect(events.some((e) => e.label === "Failed sign-in" && e.outcome === "failure")).toBe(true);
    const stored = await systemDb().select().from(authEvents);
    expect(JSON.stringify(stored)).not.toContain(email);
    expect(JSON.stringify(stored)).not.toContain("definitely-wrong-password");
  });

  it("records a successful sign-in", async () => {
    const owner = await org.as("owner");
    const before = (await listSecurityEvents(owner, q({ category: "signin" }))).events.filter((e) => e.label === "Signed in").length;
    await auth().api.signInEmail({ body: { email: demoEmail("auditor"), password: PASSWORD } });
    const after = (await listSecurityEvents(owner, q({ category: "signin" }))).events.filter((e) => e.label === "Signed in").length;
    expect(after).toBe(before + 1);
  });

  it("keeps attempts against unknown addresses out of every organization's view", async () => {
    await wrong(`ghost-${Math.random().toString(36).slice(2, 8)}@nowhere.example`);
    const rows = await systemDb().select().from(authEvents).where(eq(authEvents.kind, "sign_in_failed"));
    expect(rows.some((r) => r.authSubject === null)).toBe(true); // kept for abuse analysis
    const other = await otherOrganization();
    expect((await listSecurityEvents(other, q({ category: "signin" }))).events).toEqual([]);
  });

  it("flags repeated failures for a member, and not for another organization", async () => {
    const email = demoEmail("sales_manager");
    for (let i = 0; i < 3; i++) await wrong(email);
    const failures = await recentFailures(await org.as("owner"));
    expect(failures.some((f) => f.failures >= 3)).toBe(true);
    expect(await recentFailures(await otherOrganization())).toEqual([]);
  });

  it("records sessions ended by the organization's limits", async () => {
    const owner = await org.as("owner");
    await setPolicy(owner, { sessionHours: 8, idleMinutes: 15, minPasswordLength: 12, reason: "Test idle" });
    try {
      const [u] = await systemDb().select({ s: users.authSubject }).from(users).where(eq(users.email, demoEmail("marketer")));
      const header = (await issueSessionCookie(u!.s)).split(";")[0]!;
      const token = decodeURIComponent(header.split("=")[1]!).split(".")[0]!;
      await systemDb().update(authSession).set({ updatedAt: new Date(Date.now() - 3_600_000) }).where(eq(authSession.token, token));
      await expect(resolveSession(new Headers({ cookie: header }), "t")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
      expect((await listSecurityEvents(owner, q({ category: "signin" }))).events.some((e) => e.label === "Signed out after inactivity")).toBe(true);
    } finally { await setPolicy(owner, { ...DEFAULT_POLICY, reason: "Reset" }); }
  });
});

describe("timeline", () => {
  it("includes access, policy and privacy changes from the audit log, filtered by type", async () => {
    const owner = await org.as("owner");
    await setPolicy(owner, { ...DEFAULT_POLICY, minPasswordLength: 14, reason: "Timeline check" });
    await setPolicy(owner, { ...DEFAULT_POLICY, reason: "Timeline reset" });
    const all = (await listSecurityEvents(owner, q())).events;
    expect(all.some((e) => e.category === "policy" && e.label === "security.policy_changed")).toBe(true);
    const onlyPolicy = (await listSecurityEvents(owner, q({ category: "policy" }))).events;
    expect(onlyPolicy.every((e) => e.category === "policy")).toBe(true);
    expect(all.map((e) => e.at.getTime())).toEqual([...all.map((e) => e.at.getTime())].sort((a, b) => b - a));
  });

  it("paginates with a cursor", async () => {
    const owner = await org.as("owner");
    const first = await listSecurityEvents(owner, q({ limit: 2 }));
    expect(first.events).toHaveLength(2);
    expect(first.next).toBeTruthy();
    const second = await listSecurityEvents(owner, q({ limit: 2, before: first.next }));
    expect(second.events[0]!.at.getTime()).toBeLessThanOrEqual(new Date(first.next!).getTime());
  });

  it("is limited to people who can read the audit log, and export is audited", async () => {
    await expectCode(listSecurityEvents(await org.as("marketer"), q()), "FORBIDDEN");
    const owner = await org.as("owner");
    await expectCode(exportSecurityEvents(await org.as("auditor"), q()), "FORBIDDEN"); // can read audit but not export
    const csv = await exportSecurityEvents(owner, q());
    expect(csv.split("\n")[0]).toContain("Time (UTC)");
    const { events } = await listSecurityEvents(owner, q({ category: "policy" }));
    expect(events.some((e) => e.label === "export.security_events")).toBe(false); // export is in the audit log but not itself a listed security action
  });
});

describe("network prefix", () => {
  it("keeps only a coarse prefix", () => {
    expect(networkPrefix("203.0.113.77, 10.0.0.1")).toBe("203.0.113.0/24");
    expect(networkPrefix("2001:db8:abcd:1234::1")).toBe("2001:db8:abcd::/48");
    expect(networkPrefix(null)).toBeNull();
    expect(networkPrefix("not-an-ip")).toBeNull();
  });
});
