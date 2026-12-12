import { sql } from "drizzle-orm";
import {
  boolean, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

export const ROLES = ["owner", "admin", "marketing_manager", "marketer", "sales_manager", "sales_rep", "analyst", "auditor"] as const;
export const roleEnum = pgEnum("membership_role", ROLES);
export const accountStatusEnum = pgEnum("account_status", ["prospect", "customer", "former_customer", "competitor", "partner", "excluded", "archived"]);
export const verificationEnum = pgEnum("contact_verification_status", ["unknown", "provider_reported", "verified", "invalid", "unverified", "stale", "disputed"]);
export const signalStatusEnum = pgEnum("signal_status", ["pending_review", "accepted", "rejected", "dismissed", "disputed", "expired"]);
export const campaignStatusEnum = pgEnum("campaign_status", ["draft", "in_review", "approved", "scheduled", "active", "paused", "completed", "cancelled", "failed"]);
export const approvalStatusEnum = pgEnum("approval_status", ["pending", "approved", "rejected", "changes_requested", "expired", "stale"]);
export const outreachStatusEnum = pgEnum("outreach_status", ["draft", "queued", "sending", "delivery_unknown", "sent", "delivered", "deferred", "bounced", "replied", "unsubscribed", "complained", "suppressed", "failed", "cancelled"]);
export const runStatusEnum = pgEnum("agent_run_status", ["queued", "running", "waiting_approval", "succeeded", "partial", "failed", "cancelled"]);
export const stageEnum = pgEnum("opportunity_stage", ["new", "mql", "sales_accepted", "sql", "discovery", "proposal", "negotiation", "won", "lost", "nurture"]);

const id = () => uuid("id").primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date());
const ratio = (name: string) => numeric(name, { precision: 4, scale: 3, mode: "number" });
const money = (name: string, scale = 2) => numeric(name, { precision: 14, scale, mode: "number" });
const orgId = () => uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id);
const json = <T>(name: string, empty: "{}" | "[]") => jsonb(name).$type<T>().notNull().default(sql.raw(`'${empty}'::jsonb`));
type Obj = Record<string, unknown>;

/* ───── authentication (managed by Better Auth; not tenant data) ───── */
export const authUser = pgTable("auth_user", {
  id: text("id").primaryKey(), name: text("name").notNull(), email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false), image: text("image"), createdAt: createdAt(), updatedAt: updatedAt(),
  twoFactorEnabled: boolean("two_factor_enabled").default(false),
});
/** Better Auth two-factor plugin storage. The secret and backup codes are encrypted by the plugin with AUTH_SECRET. */
export const authTwoFactor = pgTable("auth_two_factor", {
  id: text("id").primaryKey(), secret: text("secret").notNull(), backupCodes: text("backup_codes").notNull(),
  userId: text("user_id").notNull().references(() => authUser.id, { onDelete: "cascade" }),
  verified: boolean("verified").default(true), failedVerificationCount: integer("failed_verification_count").default(0), lockedUntil: ts("locked_until"),
}, (t) => [index("idx_auth_two_factor_user").on(t.userId), index("idx_auth_two_factor_secret").on(t.secret)]);
export const authSession = pgTable("auth_session", {
  id: text("id").primaryKey(), expiresAt: ts("expires_at").notNull(), token: text("token").notNull().unique(),
  createdAt: createdAt(), updatedAt: updatedAt(), ipAddress: text("ip_address"), userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => authUser.id, { onDelete: "cascade" }),
}, (t) => [index("idx_auth_session_user").on(t.userId)]);
export const authAccount = pgTable("auth_account", {
  id: text("id").primaryKey(), accountId: text("account_id").notNull(), providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => authUser.id, { onDelete: "cascade" }),
  accessToken: text("access_token"), refreshToken: text("refresh_token"), idToken: text("id_token"),
  accessTokenExpiresAt: ts("access_token_expires_at"), refreshTokenExpiresAt: ts("refresh_token_expires_at"),
  scope: text("scope"), password: text("password"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [index("idx_auth_account_user").on(t.userId)]);
export const authVerification = pgTable("auth_verification", {
  id: text("id").primaryKey(), identifier: text("identifier").notNull(), value: text("value").notNull(),
  expiresAt: ts("expires_at").notNull(), createdAt: createdAt(), updatedAt: updatedAt(),
});
export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  key: text("key").primaryKey(), windowStart: ts("window_start").notNull(), count: integer("count").notNull().default(0),
});

/* ───── organizations and identity ───── */
export type OrgSettings = {
  outboundPaused: boolean;
  outboundPauseReason?: string;
  demo: boolean;
  allowSelfApproval: boolean;
  dailySendCap: number;
  contactFrequencyCapPerWeek: number;
  allowedMarkets: string[];
  senderName: string;
  senderEmail: string;
  senderVerified: boolean;
  postalFooter: string;
  replyRetentionDays: number;
  /** Security alert emails to owners and administrators. `since` marks when it was turned on; earlier events are never sent. */
  alertEmail?: { rules: string[]; since: string };
  /** Sign-in policy: absolute session length, idle timeout (0 = off) and minimum password length. */
  security?: { sessionHours: number; idleMinutes: number; minPasswordLength: number };
  /** When true, members must have two-factor authentication enrolled before they can use the app. */
  requireMfa?: boolean;
  /** Spend limits for contact enrichment and verification. Absent means the defaults in enrichment/budget.ts. */
  enrichment?: { perRunUsd: number; dailyUsd: number; autoReverify: boolean };
  /** While set, scheduled and manual retention purges are blocked. */
  legalHold?: { reason: string; since: string };
  /** Demo only: how many real seconds one sequence "day" lasts. Ignored outside demo workspaces. */
  secondsPerSequenceDay?: number;
};
export const organizations = pgTable("organizations", {
  id: id(), name: text("name").notNull(), slug: text("slug").notNull().unique(), status: text("status").notNull().default("active"),
  defaultTimezone: text("default_timezone").notNull().default("Asia/Kolkata"),
  settings: jsonb("settings").$type<OrgSettings>().notNull(), createdAt: createdAt(), updatedAt: updatedAt(),
});
export const users = pgTable("users", {
  id: id(), authSubject: text("auth_subject").notNull().unique(), email: text("email").notNull(), displayName: text("display_name"),
  status: text("status").notNull().default("active"), createdAt: createdAt(), updatedAt: updatedAt(),
});
export const memberships = pgTable("organization_memberships", {
  id: id(), organizationId: orgId(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: roleEnum("role").notNull(), status: text("status").notNull().default("active"), createdAt: createdAt(),
  /** How the membership came to exist: invite (null), sso or scim. SCIM may only manage memberships it created. */
  provisionedVia: text("provisioned_via"), externalId: text("external_id"),
}, (t) => [uniqueIndex("uq_membership").on(t.organizationId, t.userId), uniqueIndex("uq_membership_external").on(t.organizationId, t.externalId).where(sql`external_id is not null`), index("idx_memberships_user").on(t.userId, t.status)]);
export const invitations = pgTable("invitations", {
  id: id(), organizationId: orgId(), email: text("email").notNull(), role: roleEnum("role").notNull(), tokenHash: text("token_hash").notNull().unique(),
  expiresAt: ts("expires_at").notNull(), acceptedAt: ts("accepted_at"), revokedAt: ts("revoked_at"), createdBy: userRef("created_by"), createdAt: createdAt(),
});

/* ───── catalogue, knowledge, ICP ───── */
export type ServiceConfig = { valuePropositions: string[]; industries: string[]; personas: string[]; geographies: string[]; restrictions: string[]; validationStatus: string };
export type Claim = { id: string; text: string };
export const serviceOfferings = pgTable("service_offerings", {
  id: id(), organizationId: orgId(), code: text("code").notNull(), name: text("name").notNull(), description: text("description"),
  status: text("status").notNull().default("draft"), currentVersion: integer("current_version").notNull().default(1),
  config: jsonb("config").$type<ServiceConfig>().notNull(), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [uniqueIndex("uq_service_code").on(t.organizationId, t.code)]);
export const serviceOfferingVersions = pgTable("service_offering_versions", {
  id: id(), organizationId: orgId(), serviceOfferingId: uuid("service_offering_id").notNull().references(() => serviceOfferings.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), description: text("description"), approvedClaims: json<Claim[]>("approved_claims", "[]"),
  prohibitedClaims: json<string[]>("prohibited_claims", "[]"), config: json<Obj>("config", "{}"),
  createdBy: userRef("created_by"), approvedBy: userRef("approved_by"), approvedAt: ts("approved_at"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_service_version").on(t.serviceOfferingId, t.version)]);
export const knowledgeAssets = pgTable("knowledge_assets", {
  id: id(), organizationId: orgId(), title: text("title").notNull(), assetType: text("asset_type").notNull(),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id), status: text("status").notNull().default("draft"),
  version: integer("version").notNull().default(1), industry: text("industry"), accessLevel: text("access_level").notNull().default("workspace"),
  expiresAt: ts("expires_at"),
  body: text("body"), sourceUrl: text("source_url"), approvedClaims: json<Claim[]>("approved_claims", "[]"),
  createdBy: userRef("created_by"), approvedBy: userRef("approved_by"), approvedAt: ts("approved_at"), createdAt: createdAt(), updatedAt: updatedAt(),
});
export const knowledgeChunks = pgTable("knowledge_chunks", {
  id: id(), organizationId: orgId(), knowledgeAssetId: uuid("knowledge_asset_id").notNull().references(() => knowledgeAssets.id, { onDelete: "cascade" }),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  assetType: text("asset_type").notNull(), chunkIndex: integer("chunk_index").notNull(),
  content: text("content").notNull(), keywords: json<string[]>("keywords", "[]"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("uq_kb_chunk_idx").on(t.knowledgeAssetId, t.chunkIndex),
  index("idx_kb_chunks_org_svc").on(t.organizationId, t.serviceOfferingId),
]);
export const icpProfiles = pgTable("icp_profiles", {
  id: id(), organizationId: orgId(), serviceOfferingId: uuid("service_offering_id").notNull().references(() => serviceOfferings.id),
  name: text("name").notNull(), status: text("status").notNull().default("draft"), currentVersion: integer("current_version").notNull().default(1),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [uniqueIndex("uq_icp_name").on(t.organizationId, t.serviceOfferingId, t.name)]);
export type ScoringWeights = { serviceFit: number; industryFit: number; buyingSignals: number; personaFit: number; dataConfidence: number; engagement: number };
export type ScoringWeightsV2 = {
  icpFit: number;
  serviceFit: number;
  signalStrength: number;
  signalFreshness: number;
  personaFit: number;
  engagement: number;
  dataConfidence: number;
  timingReadiness: number;
};
export type ScoreThresholds = { priority: number; qualified: number; nurture: number };
export type ScoringConfig = { weights: ScoringWeightsV2; thresholds: ScoreThresholds };
export const icpVersions = pgTable("icp_profile_versions", {
  id: id(), organizationId: orgId(), icpProfileId: uuid("icp_profile_id").notNull().references(() => icpProfiles.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), markets: json<string[]>("markets", "[]"), industries: json<string[]>("industries", "[]"),
  employeeBands: json<string[]>("employee_bands", "[]"), personas: json<string[]>("personas", "[]"),
  technologyIndicators: json<string[]>("technology_indicators", "[]"), signalCategories: json<string[]>("signal_categories", "[]"),
  exclusions: json<string[]>("exclusions", "[]"), scoringWeights: jsonb("scoring_weights").$type<ScoringWeights>().notNull(),
  scoringConfig: jsonb("scoring_config").$type<ScoringConfig>(),
  createdBy: userRef("created_by"), approvedBy: userRef("approved_by"), approvedAt: ts("approved_at"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_icp_version").on(t.icpProfileId, t.version)]);

/* ───── accounts, contacts, signals, scores ───── */
export const accounts = pgTable("target_accounts", {
  id: id(), organizationId: orgId(), legalName: text("legal_name").notNull(), displayName: text("display_name"),
  normalizedName: text("normalized_name").notNull(), primaryDomain: text("primary_domain"), countryCode: text("country_code"),
  industry: text("industry"), employeeBand: text("employee_band"), revenueBand: text("revenue_band"), websiteUrl: text("website_url"),
  status: accountStatusEnum("status").notNull().default("prospect"), ownerUserId: userRef("owner_user_id"),
  dataConfidence: ratio("data_confidence").notNull().default(0.5), lastResearchedAt: ts("last_researched_at"),
  technologies: json<string[]>("technologies", "[]"), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(), deletedAt: ts("deleted_at"),
}, (t) => [
  uniqueIndex("uq_accounts_org_domain").on(t.organizationId, t.primaryDomain).where(sql`primary_domain IS NOT NULL AND deleted_at IS NULL`),
  index("idx_accounts_org_name").on(t.organizationId, t.normalizedName),
  index("idx_accounts_org_status").on(t.organizationId, t.status),
]);
export const accountSources = pgTable("account_source_records", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), externalRecordId: text("external_record_id"), sourceUrl: text("source_url"), usageNote: text("usage_note"),
  publishedAt: ts("published_at"), retrievedAt: ts("retrieved_at").notNull().defaultNow(), summary: text("summary"),
  confidence: ratio("confidence"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_account_source").on(t.organizationId, t.provider, t.externalRecordId), index("idx_account_source_account").on(t.organizationId, t.accountId)]);
export const accountFacts = pgTable("account_facts", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  factKey: text("fact_key").notNull(), value: text("value").notNull(), status: text("status").notNull(),
  confidence: ratio("confidence").notNull(), evidenceIds: json<string[]>("evidence_ids", "[]"), agentRunId: uuid("agent_run_id"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_account_fact").on(t.organizationId, t.accountId, t.factKey, t.value)]);
export const duplicateCandidates = pgTable("duplicate_candidates", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  incoming: jsonb("incoming").$type<Record<string, string>>().notNull(), reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"), reviewedBy: userRef("reviewed_by"), reviewedAt: ts("reviewed_at"),
  fingerprint: text("fingerprint").notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_duplicate_fp").on(t.organizationId, t.fingerprint)]);
export const contacts = pgTable("contacts", {
  id: id(), organizationId: orgId(), fullName: text("full_name").notNull(), firstName: text("first_name"), businessEmail: text("business_email"),
  jobTitle: text("job_title"), seniority: text("seniority"), department: text("department"), countryCode: text("country_code"),
  verificationStatus: verificationEnum("verification_status").notNull().default("unknown"), confidence: ratio("confidence").notNull().default(0.5),
  lastVerifiedAt: ts("last_verified_at"), createdAt: createdAt(), updatedAt: updatedAt(), deletedAt: ts("deleted_at"),
}, (t) => [uniqueIndex("uq_contacts_org_email").on(t.organizationId, t.businessEmail).where(sql`business_email IS NOT NULL AND deleted_at IS NULL`)]);
export const accountContacts = pgTable("account_contacts", {
  organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  relationshipType: text("relationship_type").notNull().default("employee"), isPrimary: boolean("is_primary").notNull().default(false), createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.accountId, t.contactId] }), index("idx_account_contacts_contact").on(t.organizationId, t.contactId)]);
export const contactSources = pgTable("contact_source_records", {
  id: id(), organizationId: orgId(), contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), externalRecordId: text("external_record_id"), sourceUrl: text("source_url"), usageNote: text("usage_note"),
  retrievedAt: ts("retrieved_at").notNull().defaultNow(), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_contact_source").on(t.organizationId, t.provider, t.externalRecordId)]);
export const eligibilityRecords = pgTable("contact_eligibility_records", {
  id: id(), organizationId: orgId(), contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  marketCode: text("market_code").notNull(), purpose: text("purpose").notNull(), basisType: text("basis_type").notNull(),
  sourceReference: text("source_reference"), recordedAt: ts("recorded_at").notNull().defaultNow(), reviewedBy: userRef("reviewed_by"),
  reviewStatus: text("review_status").notNull().default("pending"),
}, (t) => [index("idx_eligibility_contact").on(t.organizationId, t.contactId, t.purpose)]);
export const signals = pgTable("buying_signals", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  signalType: text("signal_type").notNull(), title: text("title").notNull(), neutralSummary: text("neutral_summary").notNull(),
  opportunityHypothesis: text("opportunity_hypothesis"), eventDate: ts("event_date"), detectedAt: ts("detected_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(), confidence: ratio("confidence").notNull(), strength: ratio("strength").notNull().default(0.5),
  status: signalStatusEnum("status").notNull().default("pending_review"), relevantServiceIds: json<string[]>("relevant_service_ids", "[]"),
  reviewedBy: userRef("reviewed_by"), reviewedAt: ts("reviewed_at"), reviewReason: text("review_reason"), sourceFingerprint: text("source_fingerprint"), createdAt: createdAt(),
}, (t) => [
  index("idx_signals_org_account").on(t.organizationId, t.accountId, t.detectedAt),
  index("idx_signals_org_status").on(t.organizationId, t.status, t.detectedAt),
  uniqueIndex("uq_signal_fingerprint").on(t.organizationId, t.sourceFingerprint),
]);
export const signalEvidence = pgTable("signal_evidence", {
  id: id(), organizationId: orgId(), signalId: uuid("signal_id").notNull().references(() => signals.id, { onDelete: "cascade" }),
  sourceType: text("source_type").notNull(), sourceName: text("source_name").notNull(), sourceUrl: text("source_url"),
  publishedAt: ts("published_at"), retrievedAt: ts("retrieved_at").notNull().defaultNow(), shortSummary: text("short_summary").notNull(),
  confidence: ratio("confidence").notNull(), usageNote: text("usage_note"), createdAt: createdAt(),
}, (t) => [index("idx_evidence_signal").on(t.organizationId, t.signalId)]);
export type ScoreDimension = { key: keyof ScoringWeights | keyof ScoringWeightsV2; label: string; points: number; max: number; explanation: string; evidenceIds: string[] };
export const scoreSnapshots = pgTable("lead_score_snapshots", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }), icpVersionId: uuid("icp_profile_version_id").notNull().references(() => icpVersions.id),
  scoreVersion: text("score_version").notNull(), totalScore: integer("total_score").notNull(), confidence: ratio("confidence").notNull(),
  label: text("label").notNull(), excluded: boolean("excluded").notNull().default(false), dimensions: jsonb("dimensions").$type<ScoreDimension[]>().notNull(),
  explanation: text("explanation").notNull(), evidenceIds: json<string[]>("evidence_ids", "[]"), inputHash: text("input_hash").notNull(),
  isLatest: boolean("is_latest").notNull().default(true), createdAt: createdAt(),
}, (t) => [index("idx_scores_latest").on(t.organizationId, t.isLatest, t.totalScore), index("idx_scores_account").on(t.organizationId, t.accountId, t.createdAt)]);
export const scoreOverrides = pgTable("score_overrides", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  snapshotId: uuid("snapshot_id").references(() => scoreSnapshots.id, { onDelete: "set null" }),
  previousScore: integer("previous_score"), overrideScore: integer("override_score").notNull(),
  previousLabel: text("previous_label"), overrideLabel: text("override_label").notNull(),
  disqualificationReason: text("disqualification_reason"), reason: text("reason").notNull(),
  overriddenBy: userRef("overridden_by"), createdAt: createdAt(),
}, (t) => [index("idx_score_overrides_account").on(t.organizationId, t.accountId, t.createdAt)]);

export const BUYING_COMMITTEE_ROLES = [
  "economic_buyer", "technical_buyer", "business_owner", "champion", "influencer", "procurement_legal", "operational_stakeholder",
] as const;
export const buyingCommitteeMembers = pgTable("buying_committee_members", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  role: text("role").notNull(), status: text("status").notNull().default("identified"),
  confidence: ratio("confidence").notNull().default(0.5), evidence: text("evidence"), notes: text("notes"),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [
  index("idx_committee_account").on(t.organizationId, t.accountId),
  uniqueIndex("uq_committee_account_contact_role").on(t.organizationId, t.accountId, t.contactId, t.role),
]);

export type DiscoveryCriteria = {
  markets: string[];
  industries: string[];
  employeeBands: string[];
  technologies: string[];
  signalCategories: string[];
  keywords: string[];
  excludeDomains: string[];
  excludeExisting: boolean;
  limit: number;
};
export type DiscoveredAccountItem = {
  ref: string;
  legalName: string;
  domain: string;
  countryCode: string;
  industry: string;
  employeeBand: string;
  technologies: string[];
  provider: string;
  sourceUrl: string;
  retrievedAt: string;
  confidence: number;
  missingFields: string[];
  duplicateStatus: "new" | "existing_domain" | "possible_name_match";
  existingAccountId?: string;
  importedAccountId?: string;
};
export const discoverySearches = pgTable("discovery_searches", {
  id: id(), organizationId: orgId(), name: text("name").notNull(),
  naturalLanguagePrompt: text("natural_language_prompt"),
  icpProfileId: uuid("icp_profile_id").references(() => icpProfiles.id, { onDelete: "set null" }),
  criteria: jsonb("criteria").$type<DiscoveryCriteria>().notNull(),
  scheduleCron: text("schedule_cron"), lastRunAt: ts("last_run_at"),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [index("idx_discovery_searches_org").on(t.organizationId, t.createdAt)]);
export const discoveryRuns = pgTable("discovery_runs", {
  id: id(), organizationId: orgId(), searchId: uuid("search_id").references(() => discoverySearches.id, { onDelete: "set null" }),
  icpVersionId: uuid("icp_profile_version_id").references(() => icpVersions.id, { onDelete: "set null" }),
  criteria: jsonb("criteria").$type<DiscoveryCriteria>().notNull(),
  status: text("status").notNull().default("queued"),
  providersUsed: json<string[]>("providers_used", "[]"),
  providerErrors: json<{ provider: string; error: string }[]>("provider_errors", "[]"),
  estimatedCostUsd: money("estimated_cost_usd", 4).notNull().default(0),
  totalFound: integer("total_found").notNull().default(0),
  insertedCount: integer("inserted_count").notNull().default(0),
  duplicateCount: integer("duplicate_count").notNull().default(0),
  reviewCount: integer("review_count").notNull().default(0),
  results: json<DiscoveredAccountItem[]>("results", "[]"),
  startedAt: ts("started_at"), finishedAt: ts("finished_at"),
  createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_discovery_runs_org").on(t.organizationId, t.createdAt)]);

/* ───── campaigns, content, approvals ───── */
export type ChannelConfig = {
  channel: "email"; senderEmail: string; senderName: string; dailyCap: number; sendWindowStartHour: number; sendWindowEndHour: number;
  businessDaysOnly: boolean; markets: string[]; steps: { stepNumber: number; delayDays: number; contentAssetId: string }[];
};
export type AudienceDefinition = { minScore: number; personas: string[] };
export const campaigns = pgTable("campaigns", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), objective: text("objective").notNull(),
  serviceOfferingId: uuid("service_offering_id").notNull().references(() => serviceOfferings.id),
  icpVersionId: uuid("icp_profile_version_id").notNull().references(() => icpVersions.id), status: campaignStatusEnum("status").notNull().default("draft"),
  ownerUserId: userRef("owner_user_id"), timezone: text("timezone").notNull().default("Asia/Kolkata"), budgetLimit: money("budget_limit"), currency: text("currency"),
  channelConfig: jsonb("channel_config").$type<ChannelConfig>().notNull(), audienceDefinition: jsonb("audience_definition").$type<AudienceDefinition>().notNull(),
  activeVersion: integer("active_version").notNull().default(0), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [index("idx_campaigns_org_status").on(t.organizationId, t.status, t.createdAt)]);
export const campaignVersions = pgTable("campaign_versions", {
  id: id(), organizationId: orgId(), campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), configSnapshot: jsonb("config_snapshot").$type<Obj>().notNull(), contentHash: text("content_hash").notNull(),
  audienceHash: text("audience_hash").notNull(), versionHash: text("version_hash").notNull(), policyVersion: text("policy_version").notNull(),
  createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_campaign_version").on(t.campaignId, t.version)]);
export const audienceMembers = pgTable("campaign_audience_members", {
  id: id(), organizationId: orgId(), campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  campaignVersionId: uuid("campaign_version_id").notNull().references(() => campaignVersions.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id), contactId: uuid("contact_id").notNull().references(() => contacts.id),
  eligibilityStatus: text("eligibility_status").notNull(), exclusionReason: text("exclusion_reason"), paused: boolean("paused").notNull().default(false), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_audience_member").on(t.campaignVersionId, t.contactId), index("idx_audience_campaign").on(t.organizationId, t.campaignId)]);
export const contentAssets = pgTable("content_assets", {
  id: id(), organizationId: orgId(), campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  serviceOfferingId: uuid("service_offering_id").notNull().references(() => serviceOfferings.id), contentType: text("content_type").notNull(),
  title: text("title").notNull(), persona: text("persona"), status: text("status").notNull().default("draft"),
  currentVersion: integer("current_version").notNull().default(1), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
});
export type QaFlag = { code: string; severity: "block" | "review"; message: string };
export type QaResult = { verdict: "pass" | "revise" | "reject"; flags: QaFlag[] };
export const contentRevisions = pgTable("content_revisions", {
  id: id(), organizationId: orgId(), contentAssetId: uuid("content_asset_id").notNull().references(() => contentAssets.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), subject: text("subject").notNull(), body: text("body").notNull(), claimIds: json<string[]>("claim_ids", "[]"),
  qaResult: jsonb("qa_result").$type<QaResult>().notNull(), promptVersion: text("prompt_version"), modelMetadata: json<Obj>("model_metadata", "{}"),
  createdBy: userRef("created_by"), approvedBy: userRef("approved_by"), approvedAt: ts("approved_at"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_content_revision").on(t.contentAssetId, t.version)]);
export type RiskSummary = { audienceSize: number; excluded: number; flags: string[]; campaignVersion: number };
export const approvals = pgTable("approvals", {
  id: id(), organizationId: orgId(), objectType: text("object_type").notNull(), objectId: uuid("object_id").notNull(),
  objectVersionHash: text("object_version_hash").notNull(), status: approvalStatusEnum("status").notNull().default("pending"),
  requestedBy: userRef("requested_by"), approverUserId: userRef("approver_user_id"), decisionReason: text("decision_reason"),
  riskSummary: jsonb("risk_summary").$type<RiskSummary>().notNull(), expiresAt: ts("expires_at").notNull(), decidedAt: ts("decided_at"), createdAt: createdAt(),
}, (t) => [index("idx_approvals_org_status").on(t.organizationId, t.status, t.createdAt), index("idx_approvals_object").on(t.organizationId, t.objectId)]);

export const JOURNEY_NODE_TYPES = [
  "trigger", "condition", "delay", "email", "human_approval", "ai_personalization", "crm_update", "notification", "exit",
] as const;
export type JourneyNode = {
  id: string;
  type: (typeof JOURNEY_NODE_TYPES)[number];
  label: string;
  config: Record<string, unknown>;
  nextNodeId?: string | null;
  branchFalseNodeId?: string | null;
};
export const campaignJourneys = pgTable("campaign_journeys", {
  id: id(), organizationId: orgId(), campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  name: text("name").notNull(), triggerType: text("trigger_type").notNull().default("campaign_enrollment"),
  status: text("status").notNull().default("draft"), testMode: boolean("test_mode").notNull().default(true),
  nodes: json<JourneyNode[]>("nodes", "[]"), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [index("idx_journeys_org").on(t.organizationId, t.status)]);
export const journeyRuns = pgTable("journey_runs", {
  id: id(), organizationId: orgId(), journeyId: uuid("journey_id").notNull().references(() => campaignJourneys.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  currentNodeId: text("current_node_id"), status: text("status").notNull().default("running"),
  testMode: boolean("test_mode").notNull().default(true),
  stepLog: json<{ nodeId: string; type: string; outcome: string; at: string }[]>("step_log", "[]"),
  startedAt: ts("started_at").notNull().defaultNow(), finishedAt: ts("finished_at"),
}, (t) => [index("idx_journey_runs_org").on(t.organizationId, t.journeyId, t.startedAt)]);

export type ExperimentVariant = { key: "A" | "B"; label: string; contentAssetId: string; splitPercent: number; sends: number; positiveReplies: number };
export const campaignExperiments = pgTable("campaign_experiments", {
  id: id(), organizationId: orgId(), campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  name: text("name").notNull(), hypothesis: text("hypothesis").notNull(), primaryKpi: text("primary_kpi").notNull().default("positive_reply_rate"),
  variants: json<ExperimentVariant[]>("variants", "[]"), status: text("status").notNull().default("draft"),
  winnerVariant: text("winner_variant"), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [index("idx_experiments_campaign").on(t.organizationId, t.campaignId)]);

/* ───── outreach, replies, suppression ───── */
export const outreachMessages = pgTable("outreach_messages", {
  id: id(), organizationId: orgId(), campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  campaignVersionId: uuid("campaign_version_id").notNull().references(() => campaignVersions.id), stepNumber: integer("step_number").notNull(),
  contentRevisionId: uuid("content_revision_id").notNull().references(() => contentRevisions.id),
  accountId: uuid("account_id").notNull().references(() => accounts.id), contactId: uuid("contact_id").notNull().references(() => contacts.id),
  status: outreachStatusEnum("status").notNull().default("queued"), idempotencyKey: text("idempotency_key").notNull(),
  provider: text("provider"), providerMessageId: text("provider_message_id"), subject: text("subject"), renderedBody: text("rendered_body"),
  scheduledAt: ts("scheduled_at").notNull(), attempts: integer("attempts").notNull().default(0), sentAt: ts("sent_at"), deliveredAt: ts("delivered_at"),
  lastEventAt: ts("last_event_at"), failureCode: text("failure_code"), failureSafeMessage: text("failure_safe_message"), createdAt: createdAt(),
}, (t) => [
  uniqueIndex("uq_outreach_idem").on(t.organizationId, t.idempotencyKey),
  uniqueIndex("uq_outreach_provider_msg").on(t.organizationId, t.provider, t.providerMessageId),
  index("idx_outreach_campaign_status").on(t.organizationId, t.campaignId, t.status),
  index("idx_outreach_contact").on(t.organizationId, t.contactId, t.createdAt),
]);
export const webhookEvents = pgTable("provider_webhook_events", {
  id: id(), organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }), provider: text("provider").notNull(),
  providerEventId: text("provider_event_id").notNull(), eventType: text("event_type").notNull(), occurredAt: ts("occurred_at"), processedAt: ts("processed_at"),
  processingStatus: text("processing_status").notNull().default("received"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_webhook_event").on(t.provider, t.providerEventId)]);
export type ReplyClassification = { rationale: string; evidenceSpans: string[]; expressedNeed: string | null; nextAction: string; method: "deterministic" | "model" };
export const replies = pgTable("replies", {
  id: id(), organizationId: orgId(), outreachMessageId: uuid("outreach_message_id").references(() => outreachMessages.id, { onDelete: "set null" }),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }), contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  providerReplyId: text("provider_reply_id").notNull(), category: text("category").notNull().default("unknown"), confidence: ratio("confidence"),
  bodyText: text("body_text"), classification: jsonb("classification").$type<ReplyClassification>(), reviewRequired: boolean("review_required").notNull().default(true),
  reviewedBy: userRef("reviewed_by"), reviewedAt: ts("reviewed_at"), receivedAt: ts("received_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("uq_reply_provider").on(t.organizationId, t.providerReplyId), index("idx_replies_org_received").on(t.organizationId, t.receivedAt)]);
export const suppressions = pgTable("suppression_entries", {
  id: id(), organizationId: orgId(), contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  emailHash: text("email_hash"), domain: text("domain"), scope: text("scope").notNull().default("contact"), reason: text("reason").notNull(),
  source: text("source").notNull(), effectiveAt: ts("effective_at").notNull().defaultNow(), createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_suppression_email").on(t.organizationId, t.emailHash), uniqueIndex("uq_suppression_domain").on(t.organizationId, t.domain), index("idx_suppression_contact").on(t.organizationId, t.contactId)]);
export const globalSuppressions = pgTable("global_suppressions", {
  id: id(), emailHash: text("email_hash"), domain: text("domain"), scope: text("scope").notNull().default("contact"),
  reason: text("reason").notNull(), source: text("source").notNull(), effectiveAt: ts("effective_at").notNull().defaultNow(),
  createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_global_suppression_email").on(t.emailHash), uniqueIndex("uq_global_suppression_domain").on(t.domain)]);
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: id(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(), expiresAt: ts("expires_at").notNull(), usedAt: ts("used_at"), createdAt: createdAt(),
}, (t) => [index("idx_pwd_reset_user").on(t.userId)]);

/* ───── inbound, chat & unified inbox ───── */
export type FormQuestion = { key: string; label: string; required: boolean; placeholder?: string };
export const inboundForms = pgTable("inbound_forms", {
  id: id(), organizationId: orgId(), slug: text("slug").notNull(), name: text("name").notNull(),
  formType: text("form_type").notNull().default("contact_us"),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  marketCode: text("market_code").notNull().default("IN"),
  questions: json<FormQuestion[]>("questions", "[]"),
  active: boolean("active").notNull().default(true),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [uniqueIndex("uq_inbound_form_slug").on(t.organizationId, t.slug)]);

export const inboundSubmissions = pgTable("inbound_submissions", {
  id: id(), organizationId: orgId(), formId: uuid("form_id").references(() => inboundForms.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  email: text("email").notNull(), fullName: text("full_name").notNull(), companyName: text("company_name").notNull(),
  countryCode: text("country_code").notNull().default("IN"),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  urgency: text("urgency").notNull().default("normal"), timeline: text("timeline"),
  answers: json<Obj>("answers", "{}"), consentGiven: boolean("consent_given").notNull().default(false),
  consentText: text("consent_text"), score: integer("score").notNull().default(0),
  routingOwnerId: userRef("routing_owner_id"), status: text("status").notNull().default("new"),
  slaDueAt: ts("sla_due_at"), createdAt: createdAt(),
}, (t) => [index("idx_inbound_sub_org").on(t.organizationId, t.status, t.createdAt)]);

export const chatSessions = pgTable("chat_sessions", {
  id: id(), organizationId: orgId(), sessionToken: text("session_token").notNull(),
  visitorName: text("visitor_name"), visitorEmail: text("visitor_email"), companyName: text("company_name"),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  status: text("status").notNull().default("active"), handoffReason: text("handoff_reason"),
  retentionExpiresAt: ts("retention_expires_at").notNull(),
  createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [uniqueIndex("uq_chat_session_token").on(t.organizationId, t.sessionToken), index("idx_chat_sessions_org").on(t.organizationId, t.status)]);

export const chatMessages = pgTable("chat_messages", {
  id: id(), organizationId: orgId(), sessionId: uuid("session_id").notNull().references(() => chatSessions.id, { onDelete: "cascade" }),
  role: text("role").notNull(), content: text("content").notNull(),
  citedAssetIds: json<string[]>("cited_asset_ids", "[]"),
  createdAt: createdAt(),
}, (t) => [index("idx_chat_msgs_session").on(t.organizationId, t.sessionId, t.createdAt)]);

export const inboxThreads = pgTable("inbox_threads", {
  id: id(), organizationId: orgId(), channel: text("channel").notNull(),
  sourceType: text("source_type").notNull(), sourceId: uuid("source_id").notNull(),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  subject: text("subject").notNull(), preview: text("preview").notNull(),
  category: text("category").notNull().default("unknown"),
  priority: text("priority").notNull().default("normal"),
  assignedTo: userRef("assigned_to"), slaDueAt: ts("sla_due_at"),
  status: text("status").notNull().default("open"), escalatedReason: text("escalated_reason"),
  suggestedReply: text("suggested_reply"),
  createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("uq_inbox_source").on(t.organizationId, t.sourceType, t.sourceId),
  index("idx_inbox_org_status").on(t.organizationId, t.status, t.createdAt),
]);

/* ───── sales ───── */
export type SalesBrief = { summary: string; discoveryQuestions: string[]; serviceRelevance: string; nextAction: string; unknowns: string[]; evidenceIds: string[] };
export const opportunities = pgTable("opportunities", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id), primaryContactId: uuid("primary_contact_id").references(() => contacts.id),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id), sourceCampaignId: uuid("source_campaign_id").references(() => campaigns.id),
  sourceReplyId: uuid("source_reply_id").references(() => replies.id, { onDelete: "set null" }), name: text("name").notNull(), stage: stageEnum("stage").notNull().default("new"),
  estimatedValue: money("estimated_value"), currency: text("currency"), ownerUserId: userRef("owner_user_id"), brief: jsonb("brief").$type<SalesBrief>(),
  externalCrmId: text("external_crm_id"), problemStatement: text("problem_statement"), nextStep: text("next_step"),
  expectedCloseDate: ts("expected_close_date"), probability: integer("probability"),
  acceptedAt: ts("accepted_at"), closedAt: ts("closed_at"), lossReason: text("loss_reason"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [index("idx_opportunities_org_stage").on(t.organizationId, t.stage), uniqueIndex("uq_opp_reply").on(t.organizationId, t.sourceReplyId)]);
export const opportunityNotes = pgTable("opportunity_notes", {
  id: id(), organizationId: orgId(), opportunityId: uuid("opportunity_id").notNull().references(() => opportunities.id, { onDelete: "cascade" }),
  body: text("body").notNull(), createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_opp_notes_opp").on(t.organizationId, t.opportunityId, t.createdAt)]);
export const opportunityTasks = pgTable("opportunity_tasks", {
  id: id(), organizationId: orgId(), opportunityId: uuid("opportunity_id").notNull().references(() => opportunities.id, { onDelete: "cascade" }),
  title: text("title").notNull(), dueAt: ts("due_at"), status: text("status").notNull().default("open"),
  assignedTo: userRef("assigned_to"), completedAt: ts("completed_at"), createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_opp_tasks_opp").on(t.organizationId, t.opportunityId, t.status)]);
export const opportunityStageHistory = pgTable("opportunity_stage_history", {
  id: id(), organizationId: orgId(), opportunityId: uuid("opportunity_id").notNull().references(() => opportunities.id, { onDelete: "cascade" }),
  fromStage: text("from_stage"), toStage: text("to_stage").notNull(), reason: text("reason").notNull(),
  changedBy: userRef("changed_by"), createdAt: createdAt(),
}, (t) => [index("idx_opp_stage_hist").on(t.organizationId, t.opportunityId, t.createdAt)]);
export const meetings = pgTable("meetings", {
  id: id(), organizationId: orgId(), opportunityId: uuid("opportunity_id").references(() => opportunities.id, { onDelete: "set null" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id), contactId: uuid("contact_id").references(() => contacts.id),
  title: text("title").notNull(), startsAt: ts("starts_at").notNull(), endsAt: ts("ends_at").notNull(), timezone: text("timezone").notNull(),
  status: text("status").notNull().default("scheduled"), ownerUserId: userRef("owner_user_id"), createdAt: createdAt(),
}, (t) => [index("idx_meetings_org_start").on(t.organizationId, t.startsAt)]);

/* ───── operations ───── */
export const agentRuns = pgTable("agent_runs", {
  id: id(), organizationId: orgId(), workflowName: text("workflow_name").notNull(), workflowVersion: text("workflow_version").notNull(),
  workflowRunId: text("workflow_run_id"), correlationId: text("correlation_id"), status: runStatusEnum("status").notNull().default("queued"), initiatedBy: userRef("initiated_by"),
  parentObjectType: text("parent_object_type"), parentObjectId: uuid("parent_object_id"), idempotencyKey: text("idempotency_key").notNull(),
  provider: text("provider"), model: text("model"), promptVersion: text("prompt_version"), inputSummary: json<Obj>("input_summary", "{}"),
  outputSummary: json<Obj>("output_summary", "{}"), estimatedCost: money("estimated_cost", 6).notNull().default(0),
  tokenUsage: jsonb("token_usage").$type<{ input: number; output: number }>().notNull().default(sql`'{"input":0,"output":0}'::jsonb`),
  attempt: integer("attempt").notNull().default(1), startedAt: ts("started_at"), finishedAt: ts("finished_at"), errorCode: text("error_code"),
  errorSafeMessage: text("error_safe_message"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_agent_run_idem").on(t.organizationId, t.idempotencyKey), index("idx_agent_runs_org_status").on(t.organizationId, t.status, t.createdAt)]);
export const agentRunSteps = pgTable("agent_run_steps", {
  id: id(), organizationId: orgId(), agentRunId: uuid("agent_run_id").notNull().references(() => agentRuns.id, { onDelete: "cascade" }),
  stepKey: text("step_key").notNull(), agentId: text("agent_id"), stepStatus: text("step_status").notNull(), outputRedacted: json<Obj>("output_redacted", "{}"),
  provider: text("provider"), model: text("model"), promptVersion: text("prompt_version"),
  tokenUsage: jsonb("token_usage").$type<{ input: number; output: number }>(), estimatedCost: money("estimated_cost", 6),
  startedAt: ts("started_at"), finishedAt: ts("finished_at"), errorCode: text("error_code"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_run_step").on(t.agentRunId, t.stepKey)]);
export const integrationConnections = pgTable("integration_connections", {
  id: id(), organizationId: orgId(), provider: text("provider").notNull(), category: text("category").notNull(), displayName: text("display_name").notNull(),
  status: text("status").notNull().default("not_connected"), mode: text("mode").notNull().default("unavailable"), lastTestedAt: ts("last_tested_at"),
  lastErrorCode: text("last_error_code"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_integration").on(t.organizationId, t.provider, t.category)]);
export const savedViews = pgTable("saved_views", {
  id: id(), organizationId: orgId(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  page: text("page").notNull(), name: text("name").notNull(), query: text("query").notNull(), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_saved_view").on(t.organizationId, t.userId, t.page, t.name)]);
export const auditLogs = pgTable("audit_logs", {
  id: id(), organizationId: orgId(), actorUserId: userRef("actor_user_id"), actorType: text("actor_type").notNull().default("user"),
  action: text("action").notNull(), objectType: text("object_type"), objectId: uuid("object_id"), outcome: text("outcome").notNull().default("success"),
  reason: text("reason"), requestId: text("request_id"), details: jsonb("details").$type<Obj>(), createdAt: createdAt(),
}, (t) => [index("idx_audit_org_created").on(t.organizationId, t.createdAt)]);
export const operationalAlerts = pgTable("operational_alerts", {
  id: id(), organizationId: orgId(), severity: text("severity").notNull().default("warning"),
  category: text("category").notNull(), title: text("title").notNull(), message: text("message").notNull(),
  correlationId: text("correlation_id"), objectType: text("object_type"), objectId: uuid("object_id"),
  status: text("status").notNull().default("open"), acknowledgedBy: userRef("acknowledged_by"),
  acknowledgedAt: ts("acknowledged_at"), resolvedAt: ts("resolved_at"),
  metadata: json<Obj>("metadata", "{}"), createdAt: createdAt(),
}, (t) => [index("idx_alerts_org_status").on(t.organizationId, t.status, t.createdAt)]);
export const deadLetterJobs = pgTable("dead_letter_jobs", {
  id: id(), organizationId: orgId(), jobType: text("job_type").notNull(), jobKey: text("job_key").notNull(),
  payload: json<Obj>("payload", "{}"), errorCode: text("error_code").notNull(), errorMessage: text("error_message").notNull(),
  correlationId: text("correlation_id"), attempts: integer("attempts").notNull().default(1),
  status: text("status").notNull().default("pending"), replayedBy: userRef("replayed_by"), replayedAt: ts("replayed_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("uq_dlq_org_key").on(t.organizationId, t.jobType, t.jobKey),
  index("idx_dlq_org_status").on(t.organizationId, t.status, t.createdAt),
]);

export const attributionTouches = pgTable("attribution_touches", {
  id: id(), organizationId: orgId(), idempotencyKey: text("idempotency_key").notNull(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  signalId: uuid("signal_id").references(() => signals.id, { onDelete: "set null" }),
  opportunityId: uuid("opportunity_id").references(() => opportunities.id, { onDelete: "set null" }),
  touchType: text("touch_type").notNull(), channel: text("channel").notNull(), sourceName: text("source_name").notNull(),
  occurredAt: ts("occurred_at").notNull(), metadata: json<Obj>("metadata", "{}"), createdAt: createdAt(),
}, (t) => [
  uniqueIndex("uq_attribution_touch_idem").on(t.organizationId, t.idempotencyKey),
  index("idx_attribution_account").on(t.organizationId, t.accountId, t.occurredAt),
]);

export const agentEvaluations = pgTable("agent_evaluations", {
  id: id(), organizationId: orgId(), agentId: text("agent_id").notNull(),
  promptVersion: text("prompt_version").notNull(), model: text("model").notNull(),
  datasetName: text("dataset_name").notNull(), sampleCount: integer("sample_count").notNull(),
  passCount: integer("pass_count").notNull(), groundednessScore: ratio("groundedness_score").notNull(),
  schemaValidityRate: ratio("schema_validity_rate").notNull(), avgLatencyMs: integer("avg_latency_ms").notNull().default(0),
  notes: text("notes"), evaluatedBy: userRef("evaluated_by"), createdAt: createdAt(),
}, (t) => [index("idx_agent_evals_org").on(t.organizationId, t.agentId, t.createdAt)]);

/* ───── advanced growth intelligence (Phase 6) ───── */
export const competitorProfiles = pgTable("competitor_profiles", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), domain: text("domain"),
  positioning: text("positioning").notNull(),
  strengths: json<string[]>("strengths", "[]"), differentiators: json<string[]>("differentiators", "[]"),
  sourceUrl: text("source_url"), lastVerifiedAt: ts("last_verified_at").notNull().defaultNow(),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [uniqueIndex("uq_competitor_org_name").on(t.organizationId, t.name)]);

export const abmLists = pgTable("abm_lists", {
  id: id(), organizationId: orgId(), name: text("name").notNull(),
  tier: text("tier").notNull().default("tier_1"),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  objective: text("objective"), createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_abm_list_name").on(t.organizationId, t.name)]);

export const abmListAccounts = pgTable("abm_list_accounts", {
  organizationId: orgId(),
  abmListId: uuid("abm_list_id").notNull().references(() => abmLists.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  notes: text("notes"), addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.abmListId, t.accountId] }), index("idx_abm_accounts_org").on(t.organizationId, t.abmListId)]);

export const marketingEvents = pgTable("marketing_events", {
  id: id(), organizationId: orgId(), title: text("title").notNull(),
  eventType: text("event_type").notNull().default("webinar"),
  startsAt: ts("starts_at").notNull(),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  marketCode: text("market_code").notNull().default("IN"),
  status: text("status").notNull().default("planned"),
  registrationFormId: uuid("registration_form_id").references(() => inboundForms.id, { onDelete: "set null" }),
  createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_marketing_events_org").on(t.organizationId, t.startsAt)]);

export const seoContentPlans = pgTable("seo_content_plans", {
  id: id(), organizationId: orgId(), topic: text("topic").notNull(), targetKeyword: text("target_keyword").notNull(),
  serviceOfferingId: uuid("service_offering_id").references(() => serviceOfferings.id, { onDelete: "set null" }),
  funnelStage: text("funnel_stage").notNull().default("awareness"),
  targetMonth: text("target_month").notNull(),
  status: text("status").notNull().default("planned"),
  createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_seo_plans_org").on(t.organizationId, t.targetMonth)]);

/* ───── audiences and intent topics (enterprise GTM brief, milestone M1/M2) ───── */
export type AudienceCriteria = {
  q?: string; country?: string; industry?: string; status?: (typeof accountStatusEnum.enumValues)[number]; minScore?: number;
  /** Only accounts with a fresh observation for this topic at or above `minIntentScore`. */
  intentTopicId?: string; minIntentScore?: number; intentLookbackDays?: number;
};

export const audienceLists = pgTable("audience_lists", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), description: text("description"),
  kind: text("kind").notNull().default("static"), criteria: jsonb("criteria").$type<AudienceCriteria>().notNull().default(sql.raw(`'{}'::jsonb`)),
  memberCount: integer("member_count").notNull().default(0), version: integer("version").notNull().default(1),
  lastRefreshedAt: ts("last_refreshed_at"), createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(), archivedAt: ts("archived_at"),
}, (t) => [uniqueIndex("uq_audience_org_name").on(t.organizationId, t.name)]);

export const audienceListMembers = pgTable("audience_list_members", {
  organizationId: orgId(),
  audienceId: uuid("audience_id").notNull().references(() => audienceLists.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  addedVia: text("added_via").notNull().default("manual"), addedBy: userRef("added_by"), addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.audienceId, t.accountId] }), index("idx_audience_members_org").on(t.organizationId, t.audienceId)]);

export const intentTopics = pgTable("intent_topics", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), description: text("description"),
  keywords: json<string[]>("keywords", "[]"), status: text("status").notNull().default("active"),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
}, (t) => [uniqueIndex("uq_intent_topic_org_name").on(t.organizationId, t.name)]);

/** Every observation carries its source. Intent is never inferred or generated by this application. */
export const intentObservations = pgTable("intent_observations", {
  id: id(), organizationId: orgId(),
  topicId: uuid("topic_id").notNull().references(() => intentTopics.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  score: integer("score").notNull(), sourceType: text("source_type").notNull(), sourceName: text("source_name").notNull(), sourceUrl: text("source_url"),
  observedAt: ts("observed_at").notNull(), ingestedAt: ts("ingested_at").notNull().defaultNow(), dedupeKey: text("dedupe_key").notNull(),
  recordedBy: userRef("recorded_by"),
}, (t) => [
  uniqueIndex("uq_intent_obs_dedupe").on(t.organizationId, t.dedupeKey),
  index("idx_intent_obs_topic").on(t.organizationId, t.topicId, t.observedAt),
  index("idx_intent_obs_account").on(t.organizationId, t.accountId, t.topicId, t.observedAt),
]);

/** Machine identities for the MCP server. Only a SHA-256 of the key is stored; the key is shown once at creation. */
export const serviceAccounts = pgTable("service_accounts", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), keyPrefix: text("key_prefix").notNull(), keyHash: text("key_hash").notNull().unique(),
  role: roleEnum("role").notNull().default("analyst"), createdBy: userRef("created_by"), createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(), lastUsedAt: ts("last_used_at"), revokedAt: ts("revoked_at"),
}, (t) => [index("idx_service_accounts_org").on(t.organizationId)]);

/* ───── enrichment waterfall and data quality (enterprise GTM brief, milestone M5) ───── */
/** Ordered provider list per organisation. Providers not listed here are appended after the listed ones, enabled, until an admin reorders them. */
export const enrichmentWaterfall = pgTable("enrichment_waterfall_steps", {
  organizationId: orgId(), capability: text("capability").notNull().default("contacts"), providerId: text("provider_id").notNull(), position: integer("position").notNull(), enabled: boolean("enabled").notNull().default(true),
  updatedBy: userRef("updated_by"), updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.organizationId, t.capability, t.providerId] })]);

/** One row per provider call in a waterfall run. The unique key makes a replayed run skip calls that already completed. */
export const enrichmentAttempts = pgTable("enrichment_attempts", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  runKey: text("run_key").notNull(), providerId: text("provider_id").notNull(), stage: text("stage").notNull(), status: text("status").notNull(),
  recordsReturned: integer("records_returned").notNull().default(0), recordsAccepted: integer("records_accepted").notNull().default(0),
  costMicroUsd: integer("cost_micro_usd").notNull().default(0), latencyMs: integer("latency_ms").notNull().default(0), errorCode: text("error_code"),
  startedAt: ts("started_at").notNull().defaultNow(), requestedBy: userRef("requested_by"),
}, (t) => [
  uniqueIndex("uq_enrichment_attempt").on(t.organizationId, t.accountId, t.runKey, t.providerId, t.stage),
  index("idx_enrichment_attempts_org").on(t.organizationId, t.startedAt),
]);

/* ───── workflow automation (enterprise GTM brief, milestone M6) ───── */
export type WorkflowTrigger = "signal_accepted" | "intent_trend" | "account_status_changed" | "contact_coverage_gap";
export type WorkflowConditions = {
  minFitScore?: number; countries?: string[]; industries?: string[];
  signalTypes?: string[]; minSignalConfidence?: number;
  intentTopicIds?: string[]; minIntentScore?: number; trends?: ("new" | "rising")[];
  toStatuses?: string[];
};
export type WorkflowAction =
  | { type: "create_task"; title: string; body?: string; assignTo: "account_owner" | "unassigned" | { userId: string } }
  | { type: "add_to_audience"; audienceId: string }
  | { type: "assign_owner"; userId: string }
  | { type: "enrich_contacts" }
  /** Pushes the account's fit score and top signal to HubSpot (creating the company if none matches). Needs approval. */
  | { type: "sync_to_crm" }
  /** Needs a human approval for every run before it executes. */
  | { type: "change_status"; toStatus: "prospect" | "former_customer" | "excluded" | "archived" };
export type WorkflowDefinition = { conditions: WorkflowConditions; actions: WorkflowAction[] };
export type WorkflowEvent = { trigger: WorkflowTrigger; accountId: string; refId: string; summary: string; signalType?: string; confidence?: number; topicId?: string; score?: number; trend?: string; fromStatus?: string; toStatus?: string };
export type WorkflowActionResult = { index: number; type: string; status: "done" | "skipped" | "failed"; detail: string };

export const workflows = pgTable("workflows", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), description: text("description"), trigger: text("trigger").$type<WorkflowTrigger>().notNull(),
  status: text("status").notNull().default("draft"), latestVersion: integer("latest_version").notNull().default(1),
  /** Version that runs while the workflow is active. Rolling back means activating an earlier version. */
  activeVersion: integer("active_version"), maxRunsPerHour: integer("max_runs_per_hour").notNull().default(20),
  createdBy: userRef("created_by"), createdAt: createdAt(), updatedAt: updatedAt(), activatedBy: userRef("activated_by"), activatedAt: ts("activated_at"),
}, (t) => [uniqueIndex("uq_workflow_org_name").on(t.organizationId, t.name), index("idx_workflows_trigger").on(t.organizationId, t.trigger, t.status)]);

export const workflowVersions = pgTable("workflow_versions", {
  id: id(), organizationId: orgId(), workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), definition: jsonb("definition").$type<WorkflowDefinition>().notNull(), note: text("note"),
  createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_workflow_version").on(t.workflowId, t.version)]);

/** Matching events are queued here inside the originating transaction, then executed after it commits. The unique key makes event replay safe. */
export const workflowRuns = pgTable("workflow_runs", {
  id: id(), organizationId: orgId(), workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
  version: integer("version").notNull(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("pending"), dedupeKey: text("dedupe_key").notNull(), event: jsonb("event").$type<WorkflowEvent>().notNull(),
  results: jsonb("results").$type<WorkflowActionResult[]>().notNull().default(sql.raw(`'[]'::jsonb`)), attempts: integer("attempts").notNull().default(0),
  errorCode: text("error_code"), createdAt: createdAt(), finishedAt: ts("finished_at"),
}, (t) => [
  uniqueIndex("uq_workflow_run_event").on(t.organizationId, t.workflowId, t.dedupeKey),
  index("idx_workflow_runs_status").on(t.organizationId, t.status, t.createdAt),
  index("idx_workflow_runs_workflow").on(t.organizationId, t.workflowId, t.createdAt),
]);

export const workflowTasks = pgTable("workflow_tasks", {
  id: id(), organizationId: orgId(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  runId: uuid("run_id").notNull().references(() => workflowRuns.id, { onDelete: "cascade" }), actionIndex: integer("action_index").notNull(),
  title: text("title").notNull(), body: text("body"), assigneeUserId: userRef("assignee_user_id"), status: text("status").notNull().default("open"),
  createdAt: createdAt(), completedAt: ts("completed_at"), completedBy: userRef("completed_by"),
}, (t) => [uniqueIndex("uq_workflow_task_action").on(t.runId, t.actionIndex), index("idx_workflow_tasks_org").on(t.organizationId, t.status, t.createdAt)]);

/* ───── CRM connector: HubSpot (enterprise GTM brief, milestone M7) ───── */
/** One row per organisation and CRM. The credential itself lives in the environment; only a fingerprint is stored so two workspaces cannot share one portal. */
export const crmConnections = pgTable("crm_connections", {
  id: id(), organizationId: orgId(), provider: text("provider").notNull(), status: text("status").notNull().default("connected"),
  credentialFingerprint: text("credential_fingerprint").notNull(), connectedBy: userRef("connected_by"), connectedAt: ts("connected_at").notNull().defaultNow(),
  lastCheckedAt: ts("last_checked_at"), lastError: text("last_error"),
}, (t) => [uniqueIndex("uq_crm_connection_org").on(t.organizationId, t.provider), uniqueIndex("uq_crm_connection_credential").on(t.provider, t.credentialFingerprint)]);

export const crmObjectMappings = pgTable("crm_object_mappings", {
  id: id(), organizationId: orgId(), provider: text("provider").notNull(), accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(), lastSyncedAt: ts("last_synced_at"), lastDirection: text("last_direction"), syncedHash: text("synced_hash"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_crm_mapping_account").on(t.organizationId, t.provider, t.accountId), uniqueIndex("uq_crm_mapping_external").on(t.organizationId, t.provider, t.externalId)]);

/* ───── Enterprise identity and retention (enterprise GTM brief, milestone M8) ───── */
/** OpenID Connect single sign-on, one per organisation. The client secret is stored encrypted and never returned. */
export const ssoConnections = pgTable("sso_connections", {
  id: id(), organizationId: orgId().unique(), issuer: text("issuer").notNull(), clientId: text("client_id").notNull(), clientSecretEnc: text("client_secret_enc").notNull(),
  defaultRole: roleEnum("default_role").notNull().default("analyst"), jitProvisioning: boolean("jit_provisioning").notNull().default(false),
  enforced: boolean("enforced").notNull().default(false), status: text("status").notNull().default("draft"),
  lastTestedAt: ts("last_tested_at"), lastLoginAt: ts("last_login_at"), updatedBy: userRef("updated_by"), createdAt: createdAt(), updatedAt: updatedAt(),
});
/** An email domain an organisation claims. Only verified claims (DNS TXT) route sign-ins, and a verified domain belongs to one organisation. */
export const ssoDomains = pgTable("sso_domains", {
  id: id(), organizationId: orgId(), domain: text("domain").notNull(), verificationToken: text("verification_token").notNull(), verifiedAt: ts("verified_at"), createdAt: createdAt(),
}, (t) => [uniqueIndex("uq_sso_domain_org").on(t.organizationId, t.domain), uniqueIndex("uq_sso_domain_verified").on(t.domain).where(sql`verified_at is not null`)]);
/** Bearer tokens an identity provider uses for SCIM provisioning. Only a hash is stored. */
export const scimTokens = pgTable("scim_tokens", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), tokenPrefix: text("token_prefix").notNull(), tokenHash: text("token_hash").notNull().unique(),
  defaultRole: roleEnum("default_role").notNull().default("analyst"), createdBy: userRef("created_by"), createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(), lastUsedAt: ts("last_used_at"), revokedAt: ts("revoked_at"),
}, (t) => [index("idx_scim_tokens_org").on(t.organizationId)]);
export const retentionPolicies = pgTable("retention_policies", {
  organizationId: orgId(), dataClass: text("data_class").notNull(), days: integer("days").notNull(), enabled: boolean("enabled").notNull().default(false),
  updatedBy: userRef("updated_by"), updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.organizationId, t.dataClass] })]);
export const retentionRuns = pgTable("retention_runs", {
  id: id(), organizationId: orgId(), trigger: text("trigger").notNull(), dryRun: boolean("dry_run").notNull(), status: text("status").notNull(),
  results: jsonb("results").$type<{ dataClass: string; days: number; matched: number; deleted: number }[]>().notNull(),
  requestedBy: userRef("requested_by"), startedAt: ts("started_at").notNull().defaultNow(),
}, (t) => [index("idx_retention_runs_org").on(t.organizationId, t.startedAt)]);

/* ───── data-subject requests (M19) ───── */
/** A request from a person to see (access) or erase what is held about them. The address itself is not stored: only a hash for matching and a masked form for display. */
export const privacyRequests = pgTable("privacy_requests", {
  id: id(), organizationId: orgId(), kind: text("kind").notNull(), subjectHash: text("subject_hash").notNull(), subjectMask: text("subject_mask").notNull(),
  status: text("status").notNull().default("open"), receivedAt: ts("received_at").notNull().defaultNow(), dueAt: ts("due_at").notNull(), note: text("note"),
  outcome: jsonb("outcome").$type<Record<string, number | string | boolean>>(), handledBy: userRef("handled_by"), completedAt: ts("completed_at"), createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_privacy_requests_org").on(t.organizationId, t.status, t.dueAt), uniqueIndex("uq_privacy_open").on(t.organizationId, t.kind, t.subjectHash).where(sql`status = 'open'`)]);

/* ───── sign-in events (M20) ───── */
/** Global like the other auth tables (a sign-in happens before an organization is chosen). Holds a hash of the address and a coarse network prefix, never the address, password or code.
 *  Organizations only ever see events of their own members; see modules/security/events. */
export const authEvents = pgTable("auth_events", {
  id: id(), at: ts("at").notNull().defaultNow(), kind: text("kind").notNull(), authSubject: text("auth_subject"), emailHash: text("email_hash"),
  networkPrefix: text("network_prefix"), detail: text("detail"),
}, (t) => [index("idx_auth_events_subject").on(t.authSubject, t.at), index("idx_auth_events_at").on(t.at)]);

/* ───── security alert webhooks (M21) ───── */
export const alertWebhooks = pgTable("alert_webhooks", {
  id: id(), organizationId: orgId(), name: text("name").notNull(), url: text("url").notNull(), secretSealed: text("secret_sealed").notNull(),
  rules: jsonb("rules").$type<string[]>().notNull(), enabled: boolean("enabled").notNull().default(true),
  /** Events at or before this time are not considered; set when the webhook is created so old history is never replayed. */
  cursorAt: ts("cursor_at").notNull().defaultNow(), createdBy: userRef("created_by"), createdAt: createdAt(),
}, (t) => [index("idx_alert_webhooks_org").on(t.organizationId, t.enabled)]);
export const alertDeliveries = pgTable("alert_deliveries", {
  id: id(), organizationId: orgId(), webhookId: uuid("webhook_id").notNull().references(() => alertWebhooks.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(), rule: text("rule").notNull(), payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status").notNull().default("pending"), attempts: integer("attempts").notNull().default(0), nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
  lastError: text("last_error"), createdAt: createdAt(), sentAt: ts("sent_at"),
}, (t) => [uniqueIndex("uq_alert_delivery").on(t.webhookId, t.eventKey), index("idx_alert_deliveries_due").on(t.organizationId, t.status, t.nextAttemptAt)]);
export const alertEmailDeliveries = pgTable("alert_email_deliveries", {
  id: id(), organizationId: orgId(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(), rule: text("rule").notNull(), payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status").notNull().default("pending"), attempts: integer("attempts").notNull().default(0), nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
  lastError: text("last_error"), createdAt: createdAt(), sentAt: ts("sent_at"),
}, (t) => [uniqueIndex("uq_alert_email_delivery").on(t.userId, t.eventKey), index("idx_alert_email_due").on(t.organizationId, t.status, t.nextAttemptAt)]);
/** A member's own choice of which security alert emails they do not want. Organization rules decide what is sent at all. */
export const alertEmailPreferences = pgTable("alert_email_preferences", {
  id: id(), organizationId: orgId(), userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  mutedRules: text("muted_rules").array().notNull().default(sql`'{}'::text[]`), updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("uq_alert_email_pref").on(t.organizationId, t.userId)]);
