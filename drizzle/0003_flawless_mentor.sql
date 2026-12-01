CREATE TABLE "buying_committee_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"contact_id" uuid,
	"role" text NOT NULL,
	"status" text DEFAULT 'identified' NOT NULL,
	"confidence" numeric(4, 3) DEFAULT 0.5 NOT NULL,
	"evidence" text,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"search_id" uuid,
	"icp_profile_version_id" uuid,
	"criteria" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"providers_used" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"estimated_cost_usd" numeric(14, 4) DEFAULT 0 NOT NULL,
	"total_found" integer DEFAULT 0 NOT NULL,
	"inserted_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"review_count" integer DEFAULT 0 NOT NULL,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"natural_language_prompt" text,
	"icp_profile_id" uuid,
	"criteria" jsonb NOT NULL,
	"schedule_cron" text,
	"last_run_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "score_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"snapshot_id" uuid,
	"previous_score" integer,
	"override_score" integer NOT NULL,
	"previous_label" text,
	"override_label" text NOT NULL,
	"disqualification_reason" text,
	"reason" text NOT NULL,
	"overridden_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "icp_profile_versions" ADD COLUMN "scoring_config" jsonb;--> statement-breakpoint
ALTER TABLE "buying_committee_members" ADD CONSTRAINT "buying_committee_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buying_committee_members" ADD CONSTRAINT "buying_committee_members_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buying_committee_members" ADD CONSTRAINT "buying_committee_members_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buying_committee_members" ADD CONSTRAINT "buying_committee_members_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_search_id_discovery_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."discovery_searches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_icp_profile_version_id_icp_profile_versions_id_fk" FOREIGN KEY ("icp_profile_version_id") REFERENCES "public"."icp_profile_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_searches" ADD CONSTRAINT "discovery_searches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_searches" ADD CONSTRAINT "discovery_searches_icp_profile_id_icp_profiles_id_fk" FOREIGN KEY ("icp_profile_id") REFERENCES "public"."icp_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_searches" ADD CONSTRAINT "discovery_searches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_overrides" ADD CONSTRAINT "score_overrides_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_overrides" ADD CONSTRAINT "score_overrides_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_overrides" ADD CONSTRAINT "score_overrides_snapshot_id_lead_score_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."lead_score_snapshots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_overrides" ADD CONSTRAINT "score_overrides_overridden_by_users_id_fk" FOREIGN KEY ("overridden_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_committee_account" ON "buying_committee_members" USING btree ("organization_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_committee_account_contact_role" ON "buying_committee_members" USING btree ("organization_id","account_id","contact_id","role");--> statement-breakpoint
CREATE INDEX "idx_discovery_runs_org" ON "discovery_runs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_discovery_searches_org" ON "discovery_searches" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_score_overrides_account" ON "score_overrides" USING btree ("organization_id","account_id","created_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON buying_committee_members TO kan_app;
--> statement-breakpoint
ALTER TABLE buying_committee_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON buying_committee_members TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON discovery_runs TO kan_app;
--> statement-breakpoint
ALTER TABLE discovery_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON discovery_runs TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON discovery_searches TO kan_app;
--> statement-breakpoint
ALTER TABLE discovery_searches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON discovery_searches TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON score_overrides TO kan_app;
--> statement-breakpoint
ALTER TABLE score_overrides ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON score_overrides TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());