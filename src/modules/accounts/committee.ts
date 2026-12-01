import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { accountContacts, accounts, BUYING_COMMITTEE_ROLES, buyingCommitteeMembers, contacts } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { notFound } from "@/lib/errors";
import { audit } from "@/modules/audit/service";
import { authorize, can, type Ctx } from "@/modules/governance/permissions";

export const COMMITTEE_ROLE_LABELS: Record<(typeof BUYING_COMMITTEE_ROLES)[number], string> = {
  economic_buyer: "Economic Buyer",
  technical_buyer: "Technical Buyer",
  business_owner: "Business Owner",
  champion: "Champion",
  influencer: "Influencer",
  procurement_legal: "Procurement / Legal",
  operational_stakeholder: "Operational Stakeholder",
};

const CRITICAL_ROLES: (typeof BUYING_COMMITTEE_ROLES)[number][] = ["economic_buyer", "technical_buyer", "champion"];

export const committeeMemberInput = z.object({
  contactId: z.uuid().optional(),
  role: z.enum(BUYING_COMMITTEE_ROLES),
  status: z.enum(["identified", "verified", "gap"]).default("identified"),
  confidence: z.coerce.number().min(0).max(1).default(0.7),
  evidence: z.string().trim().max(400).optional(),
  notes: z.string().trim().max(500).optional(),
});

export async function getBuyingCommittee(ctx: Ctx, accountId: string) {
  authorize(ctx, "data:read");
  const pii = can(ctx.role, "contact:read_pii");
  return withTenant(ctx.organizationId, async (tx) => {
    const [account] = await tx.select({ id: accounts.id }).from(accounts)
      .where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!account) throw notFound("Account");
    const rows = await tx.select({
      member: buyingCommitteeMembers,
      contactName: contacts.fullName,
      jobTitle: contacts.jobTitle,
      verification: contacts.verificationStatus,
    }).from(buyingCommitteeMembers)
      .leftJoin(contacts, eq(contacts.id, buyingCommitteeMembers.contactId))
      .where(and(eq(buyingCommitteeMembers.organizationId, ctx.organizationId), eq(buyingCommitteeMembers.accountId, accountId)))
      .orderBy(asc(buyingCommitteeMembers.role), asc(buyingCommitteeMembers.createdAt));

    const coveredRoles = new Set(rows.filter((r) => r.member.status !== "gap" && r.member.contactId).map((r) => r.member.role));
    const missingRoles = BUYING_COMMITTEE_ROLES.filter((r) => !coveredRoles.has(r));
    const recommendedResearchGaps = CRITICAL_ROLES.filter((r) => !coveredRoles.has(r)).map((r) => ({
      role: r,
      label: COMMITTEE_ROLE_LABELS[r],
      recommendation: `Research and verify a ${COMMITTEE_ROLE_LABELS[r]} via approved enrichment or discovery sources (never fabricate contacts).`,
    }));

    return {
      members: rows.map((r) => ({
        ...r,
        contactName: r.contactName ? (pii ? r.contactName : `${r.contactName.split(" ")[0]} •••`) : null,
      })),
      missingRoles,
      recommendedResearchGaps,
      coveragePercent: Math.round(((BUYING_COMMITTEE_ROLES.length - missingRoles.length) / BUYING_COMMITTEE_ROLES.length) * 100),
    };
  });
}

export async function upsertCommitteeMember(ctx: Ctx, accountId: string, input: z.infer<typeof committeeMemberInput>): Promise<{ id: string }> {
  authorize(ctx, "contact:write");
  return withTenant(ctx.organizationId, async (tx) => {
    const [account] = await tx.select({ id: accounts.id }).from(accounts)
      .where(and(eq(accounts.organizationId, ctx.organizationId), eq(accounts.id, accountId), isNull(accounts.deletedAt)));
    if (!account) throw notFound("Account");
    if (input.contactId) {
      const [link] = await tx.select({ contactId: accountContacts.contactId }).from(accountContacts)
        .where(and(eq(accountContacts.organizationId, ctx.organizationId), eq(accountContacts.accountId, accountId), eq(accountContacts.contactId, input.contactId)));
      if (!link) throw notFound("Contact on this account");
    }
    const status = input.contactId ? input.status : "gap";
    const [row] = await tx.insert(buyingCommitteeMembers).values({
      organizationId: ctx.organizationId,
      accountId,
      contactId: input.contactId ?? null,
      role: input.role,
      status,
      confidence: input.contactId ? input.confidence : 0,
      evidence: input.evidence,
      notes: input.notes,
      createdBy: ctx.userId,
    }).onConflictDoUpdate({
      target: [buyingCommitteeMembers.organizationId, buyingCommitteeMembers.accountId, buyingCommitteeMembers.contactId, buyingCommitteeMembers.role],
      set: { status, confidence: input.contactId ? input.confidence : 0, evidence: input.evidence, notes: input.notes, updatedAt: new Date() },
    }).returning({ id: buyingCommitteeMembers.id });
    await audit(tx, ctx, { action: "committee.updated", objectType: "account", objectId: accountId, details: { role: input.role, status } });
    return row!;
  });
}

export async function removeCommitteeMember(ctx: Ctx, id: string): Promise<void> {
  authorize(ctx, "contact:write");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.delete(buyingCommitteeMembers)
      .where(and(eq(buyingCommitteeMembers.organizationId, ctx.organizationId), eq(buyingCommitteeMembers.id, id)))
      .returning({ id: buyingCommitteeMembers.id, accountId: buyingCommitteeMembers.accountId });
    if (!rows.length) throw notFound("Committee entry");
    await audit(tx, ctx, { action: "committee.removed", objectType: "account", objectId: rows[0]!.accountId, details: { entryId: id } });
  });
}
