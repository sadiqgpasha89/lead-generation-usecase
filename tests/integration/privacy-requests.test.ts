import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { auditLogs, chatMessages, chatSessions, contacts, inboundSubmissions, suppressions } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createAccount } from "@/modules/accounts/service";
import { createContact, eraseContact } from "@/modules/contacts/service";
import { emailHash } from "@/modules/governance/suppression";
import { fulfilAccess, fulfilErasure, listRequests, maskEmail, openRequest, previewRequest, rejectRequest } from "@/modules/privacy/service";
import { setLegalHold } from "@/modules/retention/service";
import { expectCode, otherOrganization, seeded } from "../helpers";

let org: Awaited<ReturnType<typeof seeded>>;
beforeAll(async () => { org = await seeded(); });
const uniq = () => Math.random().toString(36).slice(2, 8);

/** A person who appears as a contact, a website form submission and a chat visitor. */
async function person() {
  const marketer = await org.as("marketer");
  const tag = uniq();
  const email = `dana.${tag}@subject-${tag}.example`;
  const acc = await createAccount(marketer, { legalName: `Subject Co ${tag}`, domain: `subject-${tag}.example`, countryCode: "IN", technologies: [] });
  const c = await createContact(marketer, { accountId: acc.accountId, fullName: `Dana Subject ${tag}`, jobTitle: "Head of Data", businessEmail: email, sourceNote: "Entered in test" });
  const [sub] = await withTenant(org.organizationId, (tx) => tx.insert(inboundSubmissions).values({ organizationId: org.organizationId, email: email.toUpperCase(), fullName: "Dana Subject", companyName: "Subject Co", answers: { note: "private" }, consentGiven: true }).returning({ id: inboundSubmissions.id }));
  const [chat] = await withTenant(org.organizationId, (tx) => tx.insert(chatSessions).values({ organizationId: org.organizationId, sessionToken: `t-${tag}`, visitorEmail: email, visitorName: "Dana", retentionExpiresAt: new Date(Date.now() + 86_400_000) }).returning({ id: chatSessions.id }));
  await withTenant(org.organizationId, (tx) => tx.insert(chatMessages).values({ organizationId: org.organizationId, sessionId: chat!.id, role: "user", content: "Hello from Dana" }));
  return { email, tag, contactId: c.id, submissionId: sub!.id, chatId: chat!.id };
}

describe("opening requests", () => {
  it("stores only a hash and a masked address, sets a 30-day due date and refuses duplicates", async () => {
    const owner = await org.as("owner");
    const p = await person();
    const r = await openRequest(owner, { kind: "access", email: p.email });
    expect(Math.round((r.dueAt.getTime() - Date.now()) / 86_400_000)).toBe(30);
    const row = (await listRequests(owner)).find((x) => x.id === r.id)!;
    expect(row.subjectMask).toBe(maskEmail(p.email));
    expect(JSON.stringify(row)).not.toContain(p.email);
    expect(row.subjectHash).toBe(emailHash(p.email));
    await expectCode(openRequest(owner, { kind: "access", email: p.email.toUpperCase() }), "CONFLICT");
    await openRequest(owner, { kind: "erasure", email: p.email }); // a different kind is allowed
  });

  it("flags overdue requests using the received date", async () => {
    const owner = await org.as("owner");
    const p = await person();
    const r = await openRequest(owner, { kind: "access", email: p.email, receivedAt: new Date(Date.now() - 40 * 86_400_000) });
    expect((await listRequests(owner)).find((x) => x.id === r.id)).toMatchObject({ overdue: true });
  });

  it("is limited to people with the privacy permission and to the organization", async () => {
    const p = await person();
    await expectCode(openRequest(await org.as("marketer"), { kind: "access", email: p.email }), "FORBIDDEN");
    const other = await otherOrganization();
    const r = await openRequest(await org.as("owner"), { kind: "access", email: p.email });
    await expectCode(previewRequest(other, r.id), "NOT_FOUND");
    expect((await listRequests(other)).map((x) => x.id)).not.toContain(r.id);
  });
});

describe("access requests", () => {
  it("finds the person across contacts, form submissions and chats, completes once, and records counts only", async () => {
    const owner = await org.as("owner");
    const p = await person();
    const r = await openRequest(owner, { kind: "access", email: p.email });
    expect(await previewRequest(owner, r.id)).toMatchObject({ contacts: 1, formSubmissions: 1, chatSessions: 1 });
    const bundle = await fulfilAccess(owner, r.id);
    expect(bundle.contacts).toHaveLength(1);
    expect(JSON.stringify(bundle)).toContain("Hello from Dana");
    expect(bundle.formSubmissions).toHaveLength(1);
    const row = (await listRequests(owner)).find((x) => x.id === r.id)!;
    expect(row).toMatchObject({ status: "completed", outcome: { contacts: 1, formSubmissions: 1, chatSessions: 1 } });
    expect(JSON.stringify(row)).not.toContain("Hello from Dana");
    await expectCode(fulfilAccess(owner, r.id), "CONFLICT");
    const [log] = await withTenant(org.organizationId, (tx) => tx.select({ d: auditLogs.details }).from(auditLogs).where(eq(auditLogs.action, "privacy.request_access_fulfilled")));
    expect(JSON.stringify(log)).not.toContain(p.email);
  });
});

describe("erasure requests", () => {
  it("erases every matched record, suppresses the address and completes the request", async () => {
    const owner = await org.as("owner");
    const p = await person();
    const r = await openRequest(owner, { kind: "erasure", email: p.email });
    const outcome = await fulfilErasure(owner, r.id, { reason: "Verified by reply" });
    expect(outcome).toMatchObject({ contacts: 1, formSubmissions: 1, chatSessions: 1 });
    const [c] = await withTenant(org.organizationId, (tx) => tx.select().from(contacts).where(eq(contacts.id, p.contactId)));
    expect(c).toMatchObject({ fullName: "Erased contact", businessEmail: null });
    expect(c!.deletedAt).not.toBeNull();
    const [s] = await withTenant(org.organizationId, (tx) => tx.select().from(inboundSubmissions).where(eq(inboundSubmissions.id, p.submissionId)));
    expect(s).toMatchObject({ fullName: "Erased", answers: {} });
    expect(s!.email).toMatch(/@erased\.invalid$/);
    expect(await withTenant(org.organizationId, (tx) => tx.select().from(chatSessions).where(eq(chatSessions.id, p.chatId)))).toHaveLength(0);
    expect(await withTenant(org.organizationId, (tx) => tx.select().from(chatMessages).where(eq(chatMessages.sessionId, p.chatId)))).toHaveLength(0);
    const sup = await withTenant(org.organizationId, (tx) => tx.select().from(suppressions).where(eq(suppressions.emailHash, emailHash(p.email))));
    expect(sup.length).toBeGreaterThan(0);
    // the person can be found no more, and a repeat request has nothing left to act on
    expect(await previewRequest(owner, (await openRequest(owner, { kind: "access", email: p.email })).id)).toMatchObject({ contacts: 0, formSubmissions: 0, chatSessions: 0 });
    await expectCode(fulfilErasure(owner, r.id, { reason: "Again" }), "CONFLICT");
  });

  it("suppresses an address even when nothing about the person is held", async () => {
    const owner = await org.as("owner");
    const email = `nobody-${uniq()}@nowhere.example`;
    const r = await openRequest(owner, { kind: "erasure", email });
    expect(await fulfilErasure(owner, r.id, { reason: "Precaution" })).toMatchObject({ contacts: 0 });
    expect((await withTenant(org.organizationId, (tx) => tx.select().from(suppressions).where(eq(suppressions.emailHash, emailHash(email))))).length).toBe(1);
  });

  it("is refused under a legal hold, leaving the request open and everything intact", async () => {
    const owner = await org.as("owner");
    const p = await person();
    const r = await openRequest(owner, { kind: "erasure", email: p.email });
    await setLegalHold(owner, { on: true, reason: "Litigation" });
    try {
      await expectCode(fulfilErasure(owner, r.id, { reason: "Request" }), "CONFLICT");
      await expectCode(eraseContact(owner, p.contactId, "Direct erase"), "CONFLICT"); // the single-contact tool respects the hold too
      expect((await listRequests(owner)).find((x) => x.id === r.id)!.status).toBe("open");
      const [c] = await withTenant(org.organizationId, (tx) => tx.select().from(contacts).where(eq(contacts.id, p.contactId)));
      expect(c!.businessEmail).toBe(p.email);
    } finally { await setLegalHold(owner, { on: false, reason: "Released" }); }
    await fulfilErasure(owner, r.id, { reason: "After release" });
  });

  it("can be rejected with a reason, after which it cannot be fulfilled", async () => {
    const owner = await org.as("owner");
    const p = await person();
    const r = await openRequest(owner, { kind: "erasure", email: p.email });
    await rejectRequest(owner, r.id, { reason: "Identity could not be confirmed" });
    await expectCode(fulfilErasure(owner, r.id, { reason: "x y z" }), "CONFLICT");
    const [c] = await withTenant(org.organizationId, (tx) => tx.select().from(contacts).where(eq(contacts.id, p.contactId)));
    expect(c!.businessEmail).toBe(p.email);
  });
});
