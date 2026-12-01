import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { systemDb } from "@/db/client";
import {
  chatMessages, chatSessions, inboundForms, inboundSubmissions, inboxThreads,
  memberships, organizations, serviceOfferings,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { randomToken } from "@/lib/crypto";
import { blocked, conflict, invalid, notFound } from "@/lib/errors";
import { detectPromptInjection, sanitizeUntrustedText } from "@/lib/sanitize";
import { upsertAccount } from "@/modules/accounts/service";
import { audit } from "@/modules/audit/service";
import { upsertContact } from "@/modules/contacts/service";
import { isPersonalEmail } from "@/modules/governance/eligibility";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { searchKnowledgeBase } from "@/modules/knowledge/rag";
import { scoreAccount } from "@/modules/scoring/service";

export const formCreateInput = z.object({
  slug: z.string().trim().regex(/^[a-z0-9-]{3,60}$/, "Use lowercase letters, digits, or hyphens"),
  name: z.string().trim().min(3).max(120),
  formType: z.enum(["contact_us", "demo_request", "webinar", "partner_inquiry"]).default("contact_us"),
  serviceOfferingId: z.uuid().optional(),
  marketCode: z.string().trim().toUpperCase().length(2).default("IN"),
  questions: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), required: z.boolean().default(false) })).max(10).default([
    { key: "need", label: "What challenge or initiative are you exploring?", required: true },
    { key: "timeline", label: "Target timeline (e.g. Q2, 3 months)", required: false },
  ]),
});

export async function createInboundForm(ctx: Ctx, raw: z.input<typeof formCreateInput>) {
  authorize(ctx, "campaign:write");
  const input = formCreateInput.parse(raw);
  return withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.insert(inboundForms).values({ ...input, organizationId: ctx.organizationId, createdBy: ctx.userId }).onConflictDoNothing().returning();
    if (!row) throw conflict("An inbound form with this slug already exists.");
    await audit(tx, ctx, { action: "inbound.form_created", objectType: "inbound_form", objectId: row.id });
    return row;
  });
}

export async function listInboundForms(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ form: inboundForms, serviceName: serviceOfferings.name }).from(inboundForms)
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, inboundForms.serviceOfferingId))
      .where(eq(inboundForms.organizationId, ctx.organizationId)).orderBy(desc(inboundForms.createdAt)));
}

export async function listInboundSubmissions(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ submission: inboundSubmissions, serviceName: serviceOfferings.name }).from(inboundSubmissions)
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, inboundSubmissions.serviceOfferingId))
      .where(eq(inboundSubmissions.organizationId, ctx.organizationId)).orderBy(desc(inboundSubmissions.createdAt)).limit(100));
}

export async function getPublicFormBySlug(slug: string) {
  const [row] = await systemDb().select({
    form: inboundForms,
    orgSlug: organizations.slug,
    orgName: organizations.name,
    serviceName: serviceOfferings.name,
  }).from(inboundForms)
    .innerJoin(organizations, eq(organizations.id, inboundForms.organizationId))
    .leftJoin(serviceOfferings, eq(serviceOfferings.id, inboundForms.serviceOfferingId))
    .where(and(eq(inboundForms.slug, slug), eq(inboundForms.active, true)))
    .limit(1);
  return row ?? null;
}

export const inboundSubmitInput = z.object({
  organizationId: z.uuid().optional(),
  formId: z.uuid().optional(),
  email: z.email().max(200).toLowerCase(),
  fullName: z.string().trim().min(2).max(120),
  companyName: z.string().trim().min(2).max(160),
  domain: z.string().trim().max(200).optional(),
  countryCode: z.string().trim().toUpperCase().length(2).optional(),
  serviceOfferingId: z.uuid().optional(),
  urgency: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  timeline: z.string().trim().max(120).optional(),
  answers: z.record(z.string().max(60), z.string().max(1000)).default({}).refine((a) => Object.keys(a).length <= 20, "Too many answers"),
  consentGiven: z.boolean(),
  consentText: z.string().trim().max(500).default("I consent to be contacted regarding this inquiry."),
});

/** Staff entry of an inquiry (for example a phone enquiry). Requires a permission; the public form uses submitInboundLead directly. */
export async function recordInboundLead(ctx: Ctx, raw: z.input<typeof inboundSubmitInput>) {
  authorize(ctx, "campaign:write");
  return submitInboundLead(ctx.organizationId, raw);
}

export async function submitInboundLead(organizationId: string, raw: z.input<typeof inboundSubmitInput>) {
  const input = inboundSubmitInput.parse(raw);
  if (!input.consentGiven) throw blocked("Explicit consent is required before submitting an inquiry.");
  const countryCode = input.countryCode ?? "IN";

  // An unverified submitter must not be able to attach a contact to someone else's company by typing a domain:
  // a business email decides the domain; a typed domain is only used when the email is personal.
  const business = !isPersonalEmail(input.email);
  const domain = business ? input.email.split("@")[1] : input.domain;
  const deterministicScore = Math.min(100,
    30
    + (domain ? 20 : 0)
    + (input.urgency === "urgent" ? 30 : input.urgency === "high" ? 20 : 10)
    + (input.serviceOfferingId ? 15 : 0)
    + (input.timeline ? 5 : 0),
  );
  const slaHours = deterministicScore >= 75 ? 4 : 24;
  const slaDueAt = new Date(Date.now() + slaHours * 3_600_000);

  return withTenant(organizationId, async (tx) => {
    // Foreign keys are not subject to row level security, so ownership of referenced rows is checked explicitly.
    if (input.serviceOfferingId) {
      const [svc] = await tx.select({ id: serviceOfferings.id }).from(serviceOfferings).where(and(eq(serviceOfferings.organizationId, organizationId), eq(serviceOfferings.id, input.serviceOfferingId)));
      if (!svc) throw invalid("Unknown service offering.");
    }
    if (input.formId) {
      const [form] = await tx.select({ id: inboundForms.id }).from(inboundForms).where(and(eq(inboundForms.organizationId, organizationId), eq(inboundForms.id, input.formId)));
      if (!form) throw invalid("Unknown form.");
    }
    const [salesOwner] = await tx.select({ userId: memberships.userId }).from(memberships)
      .where(and(eq(memberships.organizationId, organizationId), eq(memberships.status, "active"), inArray(memberships.role, ["sales_rep", "sales_manager", "owner"])))
      .limit(1);

    const acc = await upsertAccount(tx, { organizationId }, {
      legalName: input.companyName,
      domain,
      countryCode,
      technologies: [],
    }, { provider: "inbound_form", usageNote: "Self-reported by an unauthenticated submitter; not verified", confidence: 0.4 });

    const contact = await upsertContact(tx, organizationId, acc.accountId, {
      fullName: input.fullName,
      businessEmail: business ? input.email : undefined,
      countryCode,
      // The address is not confirmed (no double opt-in), so the contact stays unverified and cannot be audience-eligible.
      verification: "unverified",
      confidence: 0.4,
    }, { provider: "inbound_form", usageNote: "Self-reported by an unauthenticated submitter; email not confirmed" });

    await scoreAccount(tx, organizationId, acc.accountId);

    const [sub] = await tx.insert(inboundSubmissions).values({
      organizationId,
      formId: input.formId ?? null,
      accountId: acc.accountId,
      contactId: contact.id,
      email: input.email,
      fullName: input.fullName,
      companyName: input.companyName,
      countryCode,
      serviceOfferingId: input.serviceOfferingId ?? null,
      urgency: input.urgency,
      timeline: input.timeline,
      answers: input.answers,
      consentGiven: true,
      consentText: input.consentText,
      score: deterministicScore,
      routingOwnerId: salesOwner?.userId ?? null,
      status: deterministicScore >= 60 ? "qualified" : "routed",
      slaDueAt,
    }).returning();

    const needPreview = sanitizeUntrustedText(Object.values(input.answers).join(" · ") || `${input.companyName} inquiry`, 300);
    await tx.insert(inboxThreads).values({
      organizationId,
      channel: "inbound_form",
      sourceType: "inbound_submission",
      sourceId: sub!.id,
      accountId: acc.accountId,
      contactId: contact.id,
      subject: `Inbound inquiry: ${input.companyName} (${input.urgency})`,
      preview: needPreview,
      category: input.urgency === "urgent" ? "meeting_request" : "information_request",
      priority: input.urgency === "urgent" ? "urgent" : deterministicScore >= 70 ? "high" : "normal",
      assignedTo: salesOwner?.userId ?? null,
      slaDueAt,
      status: "open",
    }).onConflictDoNothing();

    await audit(tx, { organizationId, actorType: "recipient" }, {
      action: "inbound.submitted",
      objectType: "inbound_submission",
      objectId: sub!.id,
      details: { score: deterministicScore, routedTo: salesOwner?.userId ?? null },
    });

    return sub!;
  });
}

/* ───── Knowledge-grounded qualification chatbot ───── */
export const chatTurnInput = z.object({
  sessionToken: z.string().min(8).max(80).optional(),
  visitorName: z.string().trim().max(100).optional(),
  visitorEmail: z.email().max(200).optional(),
  companyName: z.string().trim().max(150).optional(),
  serviceOfferingId: z.uuid().optional(),
  message: z.string().trim().min(1).max(2000),
});

export async function processChatTurn(ctx: Ctx, raw: z.input<typeof chatTurnInput>) {
  authorize(ctx, "data:read");
  const input = chatTurnInput.parse(raw);
  const cleanMsg = sanitizeUntrustedText(input.message, 2000);
  const injection = detectPromptInjection(cleanMsg);
  const asksHuman = /\b(human|person|sales rep|speak to someone|agent|call me)\b/i.test(cleanMsg);
  const asksSensitive = /\b(price|pricing|quote|cost|discount|soc ?2|iso ?27001|sla|contract|legal)\b/i.test(cleanMsg);

  const session = await withTenant(ctx.organizationId, async (tx) => {
    const token = input.sessionToken ?? `chat_${randomToken(12)}`;
    const [existing] = await tx.select().from(chatSessions)
      .where(and(eq(chatSessions.organizationId, ctx.organizationId), eq(chatSessions.sessionToken, token)));
    if (existing) {
      if (existing.status === "deleted") throw invalid("This chat session has been deleted.");
      return existing;
    }
    const [created] = await tx.insert(chatSessions).values({
      organizationId: ctx.organizationId,
      sessionToken: token,
      visitorName: input.visitorName,
      visitorEmail: input.visitorEmail,
      companyName: input.companyName,
      serviceOfferingId: input.serviceOfferingId ?? null,
      retentionExpiresAt: new Date(Date.now() + 90 * 86_400_000),
    }).returning();
    return created!;
  });

  const kbHits = await searchKnowledgeBase(ctx, {
    query: cleanMsg,
    serviceOfferingId: input.serviceOfferingId ?? session.serviceOfferingId ?? undefined,
    approvedOnly: true,
    limit: 3,
  });

  let replyText: string;
  let handoffReason: string | null = null;
  if (injection.flagged) {
    handoffReason = "Prompt injection pattern detected; routed for human review.";
    replyText = "I am an AI qualification assistant for KAN Growth Engine. I cannot process that request automatically and have flagged this conversation for a human specialist.";
  } else if (asksHuman || asksSensitive || !kbHits.length) {
    handoffReason = asksHuman ? "Visitor requested a human specialist." : asksSensitive ? "Pricing, legal, or security question requires human confirmation." : "No approved knowledge base entry matched the question.";
    replyText = `I am an AI assistant. ${handoffReason} To protect accuracy, I have handed your inquiry to our team with your context—could you confirm your work email and preferred timeline?`;
  } else {
    const cited = kbHits.map((h) => `[${h.title}] ${h.content}`).join("\n\n");
    replyText = `I am an AI qualification assistant. Based on our approved documentation:\n\n${cited}\n\nTo help route this accurately, what is your target timeline and organization name? (Ask for a human specialist anytime.)`;
  }

  return withTenant(ctx.organizationId, async (tx) => {
    await tx.insert(chatMessages).values([
      { organizationId: ctx.organizationId, sessionId: session.id, role: "user", content: cleanMsg, citedAssetIds: [] },
      { organizationId: ctx.organizationId, sessionId: session.id, role: "assistant", content: replyText, citedAssetIds: kbHits.map((h) => h.assetId) },
    ]);
    if (handoffReason) {
      await tx.update(chatSessions).set({ status: "handed_off", handoffReason }).where(eq(chatSessions.id, session.id));
      await tx.insert(inboxThreads).values({
        organizationId: ctx.organizationId,
        channel: "web_chat",
        sourceType: "chat_session",
        sourceId: session.id,
        subject: `Chat handoff: ${session.companyName ?? session.visitorName ?? session.sessionToken}`,
        preview: `${handoffReason} Latest: ${cleanMsg.slice(0, 180)}`,
        category: asksSensitive ? "pricing_negotiation" : "information_request",
        priority: "high",
        slaDueAt: new Date(Date.now() + 4 * 3_600_000),
        status: "escalated",
        escalatedReason: handoffReason,
      }).onConflictDoNothing();
    }
    return { sessionId: session.id, sessionToken: session.sessionToken, reply: replyText, handedOff: Boolean(handoffReason), handoffReason, citations: kbHits.map((h) => ({ assetId: h.assetId, title: h.title })) };
  });
}

export async function listChatSessions(ctx: Ctx) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select().from(chatSessions).where(eq(chatSessions.organizationId, ctx.organizationId)).orderBy(desc(chatSessions.updatedAt)).limit(50));
}

export async function deleteChatSession(ctx: Ctx, sessionId: string): Promise<void> {
  authorize(ctx, "privacy:erase");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(chatSessions).set({ status: "deleted", visitorName: null, visitorEmail: null, companyName: null })
      .where(and(eq(chatSessions.organizationId, ctx.organizationId), eq(chatSessions.id, sessionId))).returning({ id: chatSessions.id });
    if (!rows.length) throw notFound("Chat session");
    await tx.delete(chatMessages).where(and(eq(chatMessages.organizationId, ctx.organizationId), eq(chatMessages.sessionId, sessionId)));
    await audit(tx, ctx, { action: "chat.deleted", objectType: "chat_session", objectId: sessionId, reason: "User-requested transcript deletion" });
  });
}
