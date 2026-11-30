-- KAN Growth Engine — PostgreSQL reference schema
-- Convert into Drizzle migrations and test before production use.
-- Enable extensions only after confirming managed DB support.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
-- Optional only for semantic retrieval: CREATE EXTENSION IF NOT EXISTS vector;

CREATE TYPE membership_role AS ENUM ('admin','marketing_manager','researcher','sales','service_owner','compliance_reviewer','executive_viewer');
CREATE TYPE account_status AS ENUM ('prospect','customer','former_customer','competitor','partner','excluded','archived');
CREATE TYPE contact_verification_status AS ENUM ('unknown','provider_reported','verified','invalid','unverified');
CREATE TYPE signal_status AS ENUM ('pending_review','accepted','rejected','dismissed','expired');
CREATE TYPE campaign_status AS ENUM ('draft','in_review','approved','scheduled','active','paused','completed','cancelled','failed');
CREATE TYPE approval_status AS ENUM ('pending','approved','rejected','changes_requested','expired','stale');
CREATE TYPE outreach_status AS ENUM ('draft','queued','sent','delivered','deferred','bounced','replied','unsubscribed','complained','suppressed','failed','cancelled');
CREATE TYPE agent_run_status AS ENUM ('queued','running','waiting_approval','succeeded','partial','failed','cancelled');
CREATE TYPE opportunity_stage AS ENUM ('new','mql','sales_accepted','sql','discovery','proposal','negotiation','won','lost','nurture');

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, slug text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active', default_timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  settings jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), auth_subject text NOT NULL UNIQUE,
  email text NOT NULL, display_name text, status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, role membership_role NOT NULL,
  status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id,user_id)
);
CREATE INDEX idx_memberships_user ON organization_memberships(user_id,status);

CREATE TABLE service_offerings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code text NOT NULL, name text NOT NULL, description text, status text NOT NULL DEFAULT 'draft',
  current_version integer NOT NULL DEFAULT 1, config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (organization_id,code)
);
CREATE TABLE service_offering_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  service_offering_id uuid NOT NULL REFERENCES service_offerings(id) ON DELETE CASCADE,
  version integer NOT NULL, description text, approved_claims jsonb NOT NULL DEFAULT '[]'::jsonb,
  prohibited_claims jsonb NOT NULL DEFAULT '[]'::jsonb, source_asset_ids uuid[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id), approved_by uuid REFERENCES users(id), approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (service_offering_id,version)
);

CREATE TABLE icp_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  service_offering_id uuid NOT NULL REFERENCES service_offerings(id), name text NOT NULL,
  status text NOT NULL DEFAULT 'draft', current_version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (organization_id,service_offering_id,name)
);
CREATE TABLE icp_profile_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  icp_profile_id uuid NOT NULL REFERENCES icp_profiles(id) ON DELETE CASCADE, version integer NOT NULL,
  markets jsonb NOT NULL DEFAULT '[]'::jsonb, industries jsonb NOT NULL DEFAULT '[]'::jsonb,
  company_bands jsonb NOT NULL DEFAULT '{}'::jsonb, personas jsonb NOT NULL DEFAULT '[]'::jsonb,
  technology_indicators jsonb NOT NULL DEFAULT '[]'::jsonb, signal_categories jsonb NOT NULL DEFAULT '[]'::jsonb,
  exclusions jsonb NOT NULL DEFAULT '[]'::jsonb,
  scoring_weights jsonb NOT NULL DEFAULT '{"serviceFit":25,"industryFit":15,"buyingSignals":25,"personaFit":15,"dataConfidence":10,"engagement":10}'::jsonb,
  threshold_config jsonb NOT NULL DEFAULT '{}'::jsonb, created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id), approved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (icp_profile_id,version)
);

CREATE TABLE target_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  legal_name text NOT NULL, display_name text, normalized_name text NOT NULL, primary_domain text,
  country_code char(2), region text, industry text, sub_industry text, employee_band text, revenue_band text,
  website_url text, status account_status NOT NULL DEFAULT 'prospect', owner_user_id uuid REFERENCES users(id),
  data_confidence numeric(4,3) NOT NULL DEFAULT 0.500 CHECK (data_confidence BETWEEN 0 AND 1),
  last_researched_at timestamptz, attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
);
CREATE INDEX idx_accounts_org_name ON target_accounts(organization_id,normalized_name);
CREATE INDEX idx_accounts_org_domain ON target_accounts(organization_id,primary_domain);
CREATE INDEX idx_accounts_org_status ON target_accounts(organization_id,status);
CREATE INDEX idx_accounts_org_country_industry ON target_accounts(organization_id,country_code,industry);
CREATE TABLE account_source_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES target_accounts(id) ON DELETE CASCADE, provider text NOT NULL,
  external_record_id text, source_url text, usage_note text, retrieved_at timestamptz NOT NULL DEFAULT now(),
  raw_payload_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence numeric(4,3) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (organization_id,provider,external_record_id)
);

CREATE TABLE contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  full_name text NOT NULL, first_name text, last_name text, business_email text, business_phone text,
  job_title text, seniority text, department text, country_code char(2), linkedin_url text,
  verification_status contact_verification_status NOT NULL DEFAULT 'unknown',
  confidence numeric(4,3) NOT NULL DEFAULT 0.500 CHECK (confidence BETWEEN 0 AND 1),
  owner_user_id uuid REFERENCES users(id), last_verified_at timestamptz,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
);
CREATE INDEX idx_contacts_org_email ON contacts(organization_id,lower(business_email));
CREATE INDEX idx_contacts_org_name ON contacts(organization_id,lower(full_name));
CREATE TABLE account_contacts (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES target_accounts(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  relationship_type text NOT NULL DEFAULT 'employee', is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (account_id,contact_id)
);
CREATE INDEX idx_account_contacts_contact ON account_contacts(organization_id,contact_id);
CREATE TABLE contact_source_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, provider text NOT NULL,
  external_record_id text, source_url text, usage_note text, retrieved_at timestamptz NOT NULL DEFAULT now(),
  verification_details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id,provider,external_record_id)
);

CREATE TABLE knowledge_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title text NOT NULL, asset_type text NOT NULL, service_offering_id uuid REFERENCES service_offerings(id),
  status text NOT NULL DEFAULT 'draft', body text, source_url text,
  approved_claims jsonb NOT NULL DEFAULT '[]'::jsonb, metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id), approved_by uuid REFERENCES users(id), approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE buying_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES target_accounts(id) ON DELETE CASCADE, signal_type text NOT NULL,
  title text NOT NULL, neutral_summary text NOT NULL, opportunity_hypothesis text, event_date timestamptz,
  detected_at timestamptz NOT NULL DEFAULT now(), confidence numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  strength numeric(4,3) NOT NULL DEFAULT 0.500 CHECK (strength BETWEEN 0 AND 1),
  status signal_status NOT NULL DEFAULT 'pending_review', relevant_service_ids uuid[] NOT NULL DEFAULT '{}',
  reviewed_by uuid REFERENCES users(id), reviewed_at timestamptz, review_reason text, source_fingerprint text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_signals_org_account ON buying_signals(organization_id,account_id,detected_at DESC);
CREATE INDEX idx_signals_org_status ON buying_signals(organization_id,status,detected_at DESC);
CREATE UNIQUE INDEX uq_signal_fingerprint ON buying_signals(organization_id,source_fingerprint) WHERE source_fingerprint IS NOT NULL;
CREATE TABLE signal_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  signal_id uuid NOT NULL REFERENCES buying_signals(id) ON DELETE CASCADE, source_type text NOT NULL,
  source_name text NOT NULL, source_url text, external_record_id text, published_at timestamptz,
  retrieved_at timestamptz NOT NULL DEFAULT now(), short_summary text NOT NULL,
  confidence numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1), usage_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE lead_score_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES target_accounts(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  icp_profile_version_id uuid REFERENCES icp_profile_versions(id), score_version text NOT NULL,
  total_score integer NOT NULL CHECK (total_score BETWEEN 0 AND 100), dimensions jsonb NOT NULL,
  explanation text NOT NULL, evidence_ids uuid[] NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_lead_scores_latest ON lead_score_snapshots(organization_id,account_id,created_at DESC);

CREATE TABLE campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL, objective text NOT NULL, service_offering_id uuid NOT NULL REFERENCES service_offerings(id),
  icp_profile_version_id uuid REFERENCES icp_profile_versions(id), status campaign_status NOT NULL DEFAULT 'draft',
  owner_user_id uuid REFERENCES users(id), timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  starts_at timestamptz, ends_at timestamptz, budget_limit numeric(12,2), currency char(3),
  channel_config jsonb NOT NULL DEFAULT '{}'::jsonb, audience_definition jsonb NOT NULL DEFAULT '{}'::jsonb,
  audience_snapshot_hash text, active_version integer NOT NULL DEFAULT 1, created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_campaigns_org_status ON campaigns(organization_id,status,created_at DESC);
CREATE TABLE campaign_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, version integer NOT NULL,
  config_snapshot jsonb NOT NULL, content_hash text NOT NULL, audience_hash text NOT NULL,
  policy_version text NOT NULL, created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id,version)
);
CREATE TABLE campaign_audience_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_version_id uuid REFERENCES campaign_versions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES target_accounts(id), contact_id uuid REFERENCES contacts(id),
  eligibility_status text NOT NULL DEFAULT 'pending', exclusion_reason text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id,campaign_version_id,account_id,contact_id)
);
CREATE INDEX idx_campaign_audience_contact ON campaign_audience_members(organization_id,contact_id);
CREATE TABLE content_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  service_offering_id uuid REFERENCES service_offerings(id), content_type text NOT NULL, title text NOT NULL,
  status text NOT NULL DEFAULT 'draft', current_version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE content_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  content_asset_id uuid NOT NULL REFERENCES content_assets(id) ON DELETE CASCADE, version integer NOT NULL,
  subject text, body text NOT NULL, claims jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_asset_ids uuid[] NOT NULL DEFAULT '{}', qa_result jsonb NOT NULL DEFAULT '{}'::jsonb,
  prompt_version text, model_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id), approved_by uuid REFERENCES users(id), approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (content_asset_id,version)
);
CREATE TABLE outreach_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, name text NOT NULL,
  status text NOT NULL DEFAULT 'draft', configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE outreach_sequence_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sequence_id uuid NOT NULL REFERENCES outreach_sequences(id) ON DELETE CASCADE,
  step_number integer NOT NULL, content_revision_id uuid NOT NULL REFERENCES content_revisions(id),
  delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0), channel text NOT NULL DEFAULT 'email',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (sequence_id,step_number)
);
CREATE TABLE outreach_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  sequence_step_id uuid REFERENCES outreach_sequence_steps(id), account_id uuid NOT NULL REFERENCES target_accounts(id),
  contact_id uuid NOT NULL REFERENCES contacts(id), status outreach_status NOT NULL DEFAULT 'queued',
  idempotency_key text NOT NULL, provider text, provider_message_id text, subject text,
  sent_at timestamptz, delivered_at timestamptz, last_event_at timestamptz,
  failure_code text, failure_safe_message text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (organization_id,idempotency_key),
  UNIQUE (organization_id,provider,provider_message_id)
);
CREATE INDEX idx_outreach_campaign_status ON outreach_messages(organization_id,campaign_id,status);
CREATE INDEX idx_outreach_contact ON outreach_messages(organization_id,contact_id,created_at DESC);
CREATE TABLE provider_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  provider text NOT NULL, provider_event_id text NOT NULL, event_type text NOT NULL, occurred_at timestamptz,
  processed_at timestamptz, payload_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  processing_status text NOT NULL DEFAULT 'received', created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider,provider_event_id)
);
CREATE TABLE replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  outreach_message_id uuid REFERENCES outreach_messages(id) ON DELETE SET NULL,
  account_id uuid REFERENCES target_accounts(id) ON DELETE SET NULL, contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  provider_reply_id text, category text NOT NULL DEFAULT 'unknown', confidence numeric(4,3), summary text,
  extracted_requirement jsonb NOT NULL DEFAULT '{}'::jsonb, review_required boolean NOT NULL DEFAULT true,
  reviewed_by uuid REFERENCES users(id), reviewed_at timestamptz, received_at timestamptz NOT NULL DEFAULT now(),
  body_reference text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX idx_replies_org_received ON replies(organization_id,received_at DESC);

CREATE TABLE suppression_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL, normalized_email text, domain text,
  scope text NOT NULL DEFAULT 'contact', reason text NOT NULL, source text NOT NULL,
  effective_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz, created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_suppression_email ON suppression_entries(organization_id,normalized_email);
CREATE INDEX idx_suppression_contact ON suppression_entries(organization_id,contact_id);
CREATE TABLE contact_eligibility_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, market_code char(2), purpose text NOT NULL,
  basis_type text NOT NULL, source_reference text, recorded_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES users(id), review_status text NOT NULL DEFAULT 'pending',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX idx_eligibility_contact ON contact_eligibility_records(organization_id,contact_id,purpose);

CREATE TABLE opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES target_accounts(id), primary_contact_id uuid REFERENCES contacts(id),
  service_offering_id uuid REFERENCES service_offerings(id), source_campaign_id uuid REFERENCES campaigns(id),
  name text NOT NULL, stage opportunity_stage NOT NULL DEFAULT 'new', estimated_value numeric(14,2),
  currency char(3), owner_user_id uuid REFERENCES users(id), accepted_at timestamptz, closed_at timestamptz,
  loss_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_opportunities_org_stage ON opportunities(organization_id,stage,updated_at DESC);
CREATE TABLE meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  opportunity_id uuid REFERENCES opportunities(id) ON DELETE SET NULL,
  account_id uuid NOT NULL REFERENCES target_accounts(id), contact_id uuid REFERENCES contacts(id),
  provider text, external_event_id text, title text NOT NULL, starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL, timezone text NOT NULL, status text NOT NULL DEFAULT 'scheduled',
  owner_user_id uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), CHECK (ends_at > starts_at)
);
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  object_type text NOT NULL, object_id uuid NOT NULL, object_version_hash text NOT NULL,
  status approval_status NOT NULL DEFAULT 'pending', requested_by uuid REFERENCES users(id),
  approver_user_id uuid REFERENCES users(id), decision_reason text, risk_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_approvals_org_status ON approvals(organization_id,status,created_at DESC);

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workflow_name text NOT NULL, workflow_version text NOT NULL, status agent_run_status NOT NULL DEFAULT 'queued',
  initiated_by uuid REFERENCES users(id), parent_object_type text, parent_object_id uuid,
  provider text, model text, prompt_version text, input_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_summary jsonb NOT NULL DEFAULT '{}'::jsonb, estimated_cost numeric(12,6), token_usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz, finished_at timestamptz, error_code text, error_safe_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_agent_runs_org_status ON agent_runs(organization_id,status,created_at DESC);
CREATE TABLE agent_run_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE, step_key text NOT NULL,
  agent_id text, step_status text NOT NULL, input_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_redacted jsonb NOT NULL DEFAULT '{}'::jsonb, provider text, model text, prompt_version text,
  token_usage jsonb NOT NULL DEFAULT '{}'::jsonb, estimated_cost numeric(12,6), started_at timestamptz,
  finished_at timestamptz, error_code text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_run_id,step_key)
);
CREATE TABLE integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL, category text NOT NULL, display_name text NOT NULL,
  status text NOT NULL DEFAULT 'not_connected', credential_reference text,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb, configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_tested_at timestamptz, last_error_code text, created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id,provider,display_name)
);
CREATE TABLE external_record_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  integration_connection_id uuid NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  internal_object_type text NOT NULL, internal_object_id uuid NOT NULL,
  external_object_type text NOT NULL, external_object_id text NOT NULL,
  last_synced_at timestamptz, sync_status text NOT NULL DEFAULT 'pending', metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (integration_connection_id,internal_object_type,internal_object_id),
  UNIQUE (integration_connection_id,external_object_type,external_object_id)
);
CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id), actor_type text NOT NULL DEFAULT 'user', action text NOT NULL,
  object_type text, object_id uuid, reason text, request_id text, ip_hash text, user_agent text,
  before_summary jsonb, after_summary jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_org_created ON audit_logs(organization_id,created_at DESC);

-- Optional vector table: choose embedding model and dimensions before enabling.
-- CREATE TABLE knowledge_chunks (
--   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
--   knowledge_asset_id uuid NOT NULL REFERENCES knowledge_assets(id) ON DELETE CASCADE,
--   chunk_index integer NOT NULL, content text NOT NULL, embedding vector(1536),
--   metadata jsonb NOT NULL DEFAULT '{}'::jsonb, UNIQUE (knowledge_asset_id,chunk_index)
-- );

-- IMPORTANT: implement tenant-aware repositories first. If enabling RLS, set `app.organization_id`
-- transaction-locally (SET LOCAL) in every transaction. Never use a session-level tenant setting with
-- pooled serverless connections. Add cross-tenant tests before enabling RLS in production.
