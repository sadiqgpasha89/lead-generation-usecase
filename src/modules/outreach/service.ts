import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  accounts, audienceMembers, campaigns, contacts, contentRevisions, eligibilityRecords, outreachMessages, users,
} from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { env } from "@/lib/env";
import { conflict, notFound } from "@/lib/errors";
import { log } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { PermanentError } from "@/lib/resilience";
import { audit } from "@/modules/audit/service";
import { loadCampaign, validApproval } from "@/modules/campaigns/service";
import { evaluateDispatch, localClock, type Decision } from "@/modules/governance/eligibility";
import { readSettings } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { emailHash, isSuppressed } from "@/modules/governance/suppression";
import { emailProvider, providerAllowed, type OutboundEmail } from "@/modules/integrations/email";
import { raiseAlert, recordDeadLetter } from "@/modules/operations/service";
import { render, unsubscribeToken } from "./render";

const SENT_STATES = ["sending", "delivery_unknown", "sent", "delivered", "replied", "bounced", "complained", "unsubscribed"] as const;
const MAX_ATTEMPTS = 3;
const DEFER_MS: Record<string, number> = { KILL_SWITCH: 60_000, CAMPAIGN_PAUSED: 60_000, RECIPIENT_PAUSED: 300_000, PREVIOUS_STEP_PENDING: 60_000, PROVIDER_RATE_LIMIT: 60_000 };

export type DispatchResult = { status: string; reasons: string[] };
type Prepared = { email: OutboundEmail };

async function countSince(tx: Tx, organizationId: string, since: Date, extra: { campaignId?: string; contactId?: string }): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(outreachMessages).where(and(
    eq(outreachMessages.organizationId, organizationId), inArray(outreachMessages.status, [...SENT_STATES]), gte(outreachMessages.sentAt, since),
    extra.campaignId ? eq(outreachMessages.campaignId, extra.campaignId) : undefined, extra.contactId ? eq(outreachMessages.contactId, extra.contactId) : undefined,
  ));
  return row?.n ?? 0;
}

/** Re-evaluates every control under lock and, only if all pass, claims the message for sending. */
async function claim(organizationId: string, messageId: string, now: Date): Promise<DispatchResult | Prepared> {
  const provider = emailProvider();
  return withTenant(organizationId, async (tx) => {
    // The organization row lock serialises claims so caps cannot be exceeded by concurrent dispatchers.
    const org = await readSettings(tx, organizationId, true);
    const settings = org.settings;
    const [m] = await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, organizationId), eq(outreachMessages.id, messageId))).for("update");
    if (!m) throw notFound("Message");
    if (m.status !== "queued" && m.status !== "deferred") return { status: m.status, reasons: [] };
    if (m.scheduledAt > now) return { status: m.status, reasons: ["NOT_DUE"] };
    const campaign = await loadCampaign(tx, organizationId, m.campaignId);
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, m.contactId));
    const [account] = await tx.select().from(accounts).where(eq(accounts.id, m.accountId));
    const [member] = await tx.select().from(audienceMembers).where(and(eq(audienceMembers.campaignVersionId, m.campaignVersionId), eq(audienceMembers.contactId, m.contactId)));
    const approval = await validApproval(tx, campaign, now);
    const snapshot = (approval?.version.configSnapshot.audience ?? []) as { contactId: string; emailHash: string }[];
    const approvedRecipient = snapshot.find((a) => a.contactId === m.contactId);
    const history = await tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, organizationId), eq(outreachMessages.contactId, m.contactId)));
    const basis = await tx.select().from(eligibilityRecords).where(and(eq(eligibilityRecords.contactId, m.contactId), eq(eligibilityRecords.reviewStatus, "approved")));
    const dayStart = new Date(now.getTime() - 86_400_000);
    const clock = localClock(now, campaign.timezone);
    const config = campaign.channelConfig;
    const decision: Decision = evaluateDispatch({
      email: contact?.businessEmail ?? null,
      deleted: !contact || contact.deletedAt !== null,
      verification: contact?.verificationStatus ?? "unknown",
      countryCode: contact?.countryCode ?? null,
      accountStatus: account?.status ?? "excluded",
      allowedMarkets: settings.allowedMarkets,
      campaignMarkets: config.markets,
      approvedBasisMarkets: basis.map((b) => b.marketCode),
      suppressed: contact ? await isSuppressed(tx, organizationId, contact) : true,
      hasHardBounce: history.some((h) => h.status === "bounced"),
      outboundPaused: settings.outboundPaused,
      providerAllowed: providerAllowed(provider),
      campaignStatus: campaign.status,
      approvalValid: approval !== null && approval.version.id === m.campaignVersionId,
      senderVerified: settings.senderVerified && settings.senderEmail === config.senderEmail,
      audienceIncluded: member?.eligibilityStatus === "included" && Boolean(contact?.businessEmail) && approvedRecipient?.emailHash === emailHash(contact!.businessEmail!),
      recipientPaused: member?.paused ?? false,
      hasReplied: history.some((h) => h.campaignId === m.campaignId && h.status === "replied"),
      orgSentToday: await countSince(tx, organizationId, dayStart, {}),
      orgDailyCap: settings.dailySendCap,
      campaignSentToday: await countSince(tx, organizationId, dayStart, { campaignId: m.campaignId }),
      campaignDailyCap: config.dailyCap,
      contactSentLast7Days: await countSince(tx, organizationId, new Date(now.getTime() - 7 * 86_400_000), { contactId: m.contactId }),
      contactWeeklyCap: settings.contactFrequencyCapPerWeek,
      localHour: clock.hour,
      localWeekday: clock.weekday,
      windowStartHour: config.sendWindowStartHour,
      windowEndHour: config.sendWindowEndHour,
      businessDaysOnly: config.businessDaysOnly,
      weekendDays: contact?.countryCode === "SA" ? [5, 6] : [0, 6],
    });

    // A later step waits for the earlier one and never follows a failed one.
    const previous = history.find((h) => h.campaignVersionId === m.campaignVersionId && h.stepNumber === m.stepNumber - 1);
    if (m.stepNumber > 1) {
      if (previous && ["queued", "deferred", "sending", "delivery_unknown"].includes(previous.status)) {
        decision.reasons.push({ code: "PREVIOUS_STEP_PENDING", message: "The previous step has not completed.", temporary: true });
        if (decision.decision === "allow") decision.decision = "defer";
      } else if (!previous || !["sent", "delivered"].includes(previous.status)) {
        decision.reasons.push({ code: "PREVIOUS_STEP_FAILED", message: "The previous step was not delivered.", temporary: false });
        decision.decision = "block";
      }
    }
    const codes = decision.reasons.map((r) => r.code);
    const first = decision.reasons.find((r) => !r.temporary) ?? decision.reasons[0];

    if (decision.decision === "block") {
      const status = codes.includes("SUPPRESSED") ? "suppressed" : "cancelled";
      await tx.update(outreachMessages).set({ status, failureCode: first!.code, failureSafeMessage: first!.message, lastEventAt: now }).where(eq(outreachMessages.id, m.id));
      await audit(tx, { organizationId, actorType: "system" }, { action: "outreach.blocked", objectType: "outreach_message", objectId: m.id, outcome: "blocked", details: { codes } });
      return { status, reasons: codes };
    }
    if (decision.decision === "defer") {
      const wait = Math.max(...codes.map((c) => DEFER_MS[c] ?? 3_600_000));
      await tx.update(outreachMessages).set({ status: "deferred", scheduledAt: new Date(now.getTime() + wait), failureCode: first!.code, failureSafeMessage: first!.message, lastEventAt: now }).where(eq(outreachMessages.id, m.id));
      return { status: "deferred", reasons: codes };
    }

    const [revision] = await tx.select().from(contentRevisions).where(eq(contentRevisions.id, m.contentRevisionId));
    const [owner] = campaign.ownerUserId ? await tx.select().from(users).where(eq(users.id, campaign.ownerUserId)) : [];
    const values = { first_name: contact!.firstName ?? contact!.fullName.split(" ")[0]!, company: account!.displayName ?? account!.legalName, sender_name: owner?.displayName ?? settings.senderName };
    const link = `${env().APP_URL}/unsubscribe/${unsubscribeToken(organizationId, m.id)}`;
    const subject = render(revision!.subject, values);
    const text = `${render(revision!.body, values)}\n\n--\n${settings.postalFooter}\nUnsubscribe: ${link}`;
    await tx.update(outreachMessages).set({ status: "sending", provider: provider.name, subject, renderedBody: text, attempts: m.attempts + 1, sentAt: now, lastEventAt: now, failureCode: null, failureSafeMessage: null }).where(eq(outreachMessages.id, m.id));
    return {
      email: {
        idempotencyKey: m.idempotencyKey, from: `${settings.senderName} <${settings.senderEmail}>`, to: contact!.businessEmail!, subject, text,
        headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      },
    };
  });
}

async function settle(organizationId: string, messageId: string, update: Partial<typeof outreachMessages.$inferInsert>, action: string): Promise<void> {
  await withTenant(organizationId, async (tx) => {
    const rows = await tx.update(outreachMessages).set({ ...update, lastEventAt: new Date() })
      .where(and(eq(outreachMessages.organizationId, organizationId), eq(outreachMessages.id, messageId), inArray(outreachMessages.status, ["sending", "delivery_unknown"]))).returning({ id: outreachMessages.id });
    if (rows.length) await audit(tx, { organizationId, actorType: "system" }, { action, objectType: "outreach_message", objectId: messageId });
  });
}

/**
 * The only path to the email provider. Safe to call any number of times for the same message.
 * No force option exists.
 */
export async function dispatchMessage(organizationId: string, messageId: string, now = new Date()): Promise<DispatchResult> {
  try {
    await rateLimit(`email:${organizationId}`, 60, 60, now);
  } catch {
    return { status: "deferred", reasons: ["PROVIDER_RATE_LIMIT"] };
  }
  const claimed = await claim(organizationId, messageId, now);
  if (!("email" in claimed)) {
    if (claimed.reasons.includes("PROVIDER_NOT_ALLOWED")) {
      await raiseAlert(organizationId, {
        severity: "critical",
        category: "unauthorized_outbound",
        title: "Unauthorized outbound send blocked",
        message: "Dispatch attempted with non-simulated email provider outside authorized production outbound mode.",
        objectType: "outreach_message",
        objectId: messageId,
      });
    }
    return claimed;
  }
  const provider = emailProvider();
  try {
    const result = await provider.send(claimed.email);
    await settle(organizationId, messageId, { status: "sent", providerMessageId: result.providerMessageId }, "outreach.sent");
    return { status: "sent", reasons: [] };
  } catch (error) {
    if (error instanceof PermanentError) {
      await settle(organizationId, messageId, { status: "failed", failureCode: "PROVIDER_REJECTED", failureSafeMessage: "The provider rejected the message." }, "outreach.failed");
      await recordDeadLetter(organizationId, { jobType: "outreach", jobKey: messageId, payload: { messageId }, errorCode: "PROVIDER_REJECTED", errorMessage: "The provider rejected the message." });
      return { status: "failed", reasons: ["PROVIDER_REJECTED"] };
    }
    // The provider may or may not have accepted it: never resend blindly.
    log.warn("uncertain provider delivery", { organizationId, messageId });
    await settle(organizationId, messageId, { status: "delivery_unknown", failureCode: "DELIVERY_UNKNOWN", failureSafeMessage: "Awaiting reconciliation with the provider." }, "outreach.delivery_unknown");
    return { status: "delivery_unknown", reasons: ["DELIVERY_UNKNOWN"] };
  }
}

/** Resolves uncertain deliveries by asking the provider before any retry. */
export async function reconcile(organizationId: string, now = new Date(), staleAfterMs = 300_000): Promise<number> {
  const rows = await withTenant(organizationId, (tx) =>
    tx.select().from(outreachMessages).where(and(eq(outreachMessages.organizationId, organizationId), sql`(${outreachMessages.status} = 'delivery_unknown' or (${outreachMessages.status} = 'sending' and ${outreachMessages.lastEventAt} < ${new Date(now.getTime() - staleAfterMs).toISOString()}))`)).limit(100));
  for (const m of rows) {
    const found = await emailProvider().lookup(m.idempotencyKey);
    if (found) await settle(organizationId, m.id, { status: "sent", providerMessageId: found.providerMessageId, failureCode: null, failureSafeMessage: null }, "outreach.reconciled_sent");
    else if (!emailProvider().idempotentRetry) {
      // Cannot prove the first attempt did not go out, and the provider cannot de-duplicate: a person decides.
      await settle(organizationId, m.id, { status: "failed", failureCode: "DELIVERY_UNCONFIRMED", failureSafeMessage: "Delivery could not be confirmed and this provider cannot guarantee a safe retry. Check the provider, then replay from the dead-letter queue." }, "outreach.unconfirmed");
      await recordDeadLetter(organizationId, { jobType: "outreach", jobKey: m.id, payload: { messageId: m.id }, errorCode: "DELIVERY_UNCONFIRMED", errorMessage: "Uncertain delivery on a provider without idempotent retry." });
    } else if (m.attempts < MAX_ATTEMPTS) await settle(organizationId, m.id, { status: "queued", scheduledAt: now, sentAt: null }, "outreach.reconciled_requeued");
    else {
      await settle(organizationId, m.id, { status: "failed", failureCode: "RETRIES_EXHAUSTED", failureSafeMessage: "Delivery could not be confirmed." }, "outreach.failed");
      await recordDeadLetter(organizationId, { jobType: "outreach", jobKey: m.id, payload: { messageId: m.id }, errorCode: "RETRIES_EXHAUSTED", errorMessage: "Delivery could not be confirmed after max attempts." });
    }
  }
  return rows.length;
}

export type SequenceProgress = { processed: number; sent: number; nextDueAt: string | null; finished: boolean };

/** Dispatches due messages of one campaign and reports when the next is due. */
export async function processCampaign(organizationId: string, campaignId: string, now = new Date(), limit = 50): Promise<SequenceProgress> {
  await reconcile(organizationId, now);
  const campaign = await withTenant(organizationId, (tx) => loadCampaign(tx, organizationId, campaignId));
  if (campaign.status !== "active") return { processed: 0, sent: 0, nextDueAt: null, finished: true };
  const open = and(eq(outreachMessages.organizationId, organizationId), eq(outreachMessages.campaignId, campaignId), inArray(outreachMessages.status, ["queued", "deferred"]));
  const due = await withTenant(organizationId, (tx) =>
    tx.select({ id: outreachMessages.id }).from(outreachMessages).where(and(open, lt(outreachMessages.scheduledAt, new Date(now.getTime() + 1)))).orderBy(asc(outreachMessages.stepNumber), asc(outreachMessages.scheduledAt), asc(outreachMessages.id)).limit(limit));
  let sent = 0;
  for (const m of due) if ((await dispatchMessage(organizationId, m.id, now)).status === "sent") sent++;
  return withTenant(organizationId, async (tx) => {
    const [next] = await tx.select({ at: outreachMessages.scheduledAt }).from(outreachMessages).where(open).orderBy(asc(outreachMessages.scheduledAt)).limit(1);
    const [inflight] = await tx.select({ id: outreachMessages.id }).from(outreachMessages).where(and(eq(outreachMessages.campaignId, campaignId), inArray(outreachMessages.status, ["sending", "delivery_unknown"]))).limit(1);
    const finished = !next && !inflight;
    if (finished) {
      const done = await tx.update(campaigns).set({ status: "completed" }).where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "active"))).returning({ id: campaigns.id });
      if (done.length) await audit(tx, { organizationId, actorType: "system" }, { action: "campaign.completed", objectType: "campaign", objectId: campaignId });
    }
    const nextAt = next?.at ?? (inflight ? new Date(now.getTime() + 60_000) : null);
    return { processed: due.length, sent, nextDueAt: nextAt?.toISOString() ?? null, finished };
  });
}

/** Retries a message that failed for a transient reason. Eligibility still applies at dispatch. */
export async function retryMessage(ctx: Ctx, messageId: string): Promise<void> {
  authorize(ctx, "campaign:activate");
  await withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.update(outreachMessages).set({ status: "queued", scheduledAt: new Date(), attempts: 0, sentAt: null })
      .where(and(eq(outreachMessages.organizationId, ctx.organizationId), eq(outreachMessages.id, messageId), eq(outreachMessages.status, "failed"), eq(outreachMessages.failureCode, "RETRIES_EXHAUSTED"))).returning({ id: outreachMessages.id });
    if (!rows.length) throw conflict("Only transient delivery failures can be retried.");
    await audit(tx, ctx, { action: "outreach.retry_requested", objectType: "outreach_message", objectId: messageId });
  });
}

export async function listMessages(ctx: Ctx, campaignId?: string, limit = 100) {
  authorize(ctx, "data:read");
  return withTenant(ctx.organizationId, (tx) =>
    tx.select({ message: outreachMessages, contactName: contacts.fullName, accountName: accounts.legalName, campaignName: campaigns.name }).from(outreachMessages)
      .innerJoin(contacts, eq(contacts.id, outreachMessages.contactId)).innerJoin(accounts, eq(accounts.id, outreachMessages.accountId)).innerJoin(campaigns, eq(campaigns.id, outreachMessages.campaignId))
      .where(and(eq(outreachMessages.organizationId, ctx.organizationId), campaignId ? eq(outreachMessages.campaignId, campaignId) : undefined))
      .orderBy(desc(outreachMessages.lastEventAt), asc(outreachMessages.scheduledAt)).limit(limit));
}
