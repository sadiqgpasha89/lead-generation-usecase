/** Deterministic eligibility. Pure functions: no I/O, no model calls. Anything unknown fails closed. */
export const POLICY_VERSION = "policy-v1";

export type Reason = { code: string; message: string; temporary: boolean };
export type Decision = { decision: "allow" | "defer" | "block"; reasons: Reason[] };

export type ContactFacts = {
  email: string | null;
  deleted: boolean;
  verification: string;
  countryCode: string | null;
  accountStatus: string;
  allowedMarkets: string[];
  campaignMarkets: string[];
  approvedBasisMarkets: string[];
  suppressed: boolean;
  hasHardBounce: boolean;
};

const hard = (code: string, message: string): Reason => ({ code, message, temporary: false });
const soft = (code: string, message: string): Reason => ({ code, message, temporary: true });

const PERSONAL_DOMAINS = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "proton.me", "protonmail.com", "live.com", "aol.com", "rediffmail.com"]);
export const isPersonalEmail = (email: string): boolean => PERSONAL_DOMAINS.has(email.split("@")[1]?.toLowerCase() ?? "");

export function contactReasons(f: ContactFacts): Reason[] {
  const r: Reason[] = [];
  if (f.suppressed) r.push(hard("SUPPRESSED", "Recipient is on a suppression list."));
  if (f.deleted) r.push(hard("CONTACT_DELETED", "Contact record has been removed."));
  if (!f.email) r.push(hard("NO_BUSINESS_EMAIL", "No business email is recorded."));
  else if (isPersonalEmail(f.email)) r.push(hard("PERSONAL_EMAIL", "Personal email addresses are not permitted."));
  if (f.verification !== "verified" && f.verification !== "provider_reported") r.push(hard("UNVERIFIED_CONTACT", `Contact status "${f.verification}" is not sufficient for outreach.`));
  if (f.hasHardBounce) r.push(hard("PRIOR_HARD_BOUNCE", "A previous message hard bounced."));
  if (["customer", "competitor", "partner", "excluded", "archived"].includes(f.accountStatus)) r.push(hard("ACCOUNT_EXCLUDED", `Account status "${f.accountStatus}" excludes outreach.`));
  if (!f.countryCode) r.push(hard("UNKNOWN_JURISDICTION", "Recipient country is unknown."));
  else {
    if (!f.allowedMarkets.includes(f.countryCode)) r.push(hard("MARKET_NOT_ENABLED", `Market ${f.countryCode} is not enabled by organization policy.`));
    if (!f.campaignMarkets.includes(f.countryCode)) r.push(hard("MARKET_NOT_IN_CAMPAIGN", `Market ${f.countryCode} is not targeted by this campaign.`));
    if (!f.approvedBasisMarkets.includes(f.countryCode)) r.push(hard("NO_APPROVED_BASIS", "No reviewed lawful-basis record exists for this market."));
  }
  return r;
}

export type DispatchFacts = ContactFacts & {
  outboundPaused: boolean;
  providerAllowed: boolean;
  campaignStatus: string;
  approvalValid: boolean;
  senderVerified: boolean;
  audienceIncluded: boolean;
  recipientPaused: boolean;
  hasReplied: boolean;
  orgSentToday: number;
  orgDailyCap: number;
  campaignSentToday: number;
  campaignDailyCap: number;
  contactSentLast7Days: number;
  contactWeeklyCap: number;
  localHour: number;
  localWeekday: number; // 0 Sunday … 6 Saturday
  windowStartHour: number;
  windowEndHour: number;
  businessDaysOnly: boolean;
  weekendDays: number[];
};

export function evaluateDispatch(f: DispatchFacts): Decision {
  const r = contactReasons(f);
  if (f.outboundPaused) r.push(soft("KILL_SWITCH", "Outbound is paused for this organization."));
  if (!f.providerAllowed) r.push(hard("PROVIDER_NOT_ALLOWED", "Real outbound email is disabled in this environment."));
  if (f.campaignStatus === "paused") r.push(soft("CAMPAIGN_PAUSED", "Campaign is paused."));
  else if (f.campaignStatus !== "active") r.push(hard("CAMPAIGN_NOT_ACTIVE", `Campaign status "${f.campaignStatus}" does not permit sending.`));
  if (!f.approvalValid) r.push(hard("APPROVAL_INVALID", "No current approval matches this campaign version."));
  if (!f.senderVerified) r.push(hard("SENDER_NOT_VERIFIED", "Sender identity is not verified."));
  if (!f.audienceIncluded) r.push(hard("NOT_IN_AUDIENCE", "Recipient is not in the approved audience."));
  if (f.recipientPaused) r.push(soft("RECIPIENT_PAUSED", "Recipient is paused."));
  if (f.hasReplied) r.push(hard("ALREADY_REPLIED", "Recipient has replied; the sequence stops."));
  if (!(f.orgSentToday < f.orgDailyCap)) r.push(soft("ORG_DAILY_CAP", "Organization daily send cap reached."));
  if (!(f.campaignSentToday < f.campaignDailyCap)) r.push(soft("CAMPAIGN_DAILY_CAP", "Campaign daily send cap reached."));
  if (!(f.contactSentLast7Days < f.contactWeeklyCap)) r.push(soft("FREQUENCY_CAP", "Recipient weekly frequency cap reached."));
  if (!(f.localHour >= f.windowStartHour && f.localHour < f.windowEndHour)) r.push(soft("QUIET_HOURS", "Outside the approved send window."));
  if (f.businessDaysOnly && f.weekendDays.includes(f.localWeekday)) r.push(soft("NON_BUSINESS_DAY", "Not a business day."));
  const decision = r.some((x) => !x.temporary) ? "block" : r.length ? "defer" : "allow";
  return { decision, reasons: r };
}

export function localClock(now: Date, timeZone: string): { hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((p) => p.type === "weekday")?.value ?? "");
  return { hour, weekday };
}
