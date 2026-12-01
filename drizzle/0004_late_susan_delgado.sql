CREATE TABLE "campaign_experiments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"name" text NOT NULL,
	"hypothesis" text NOT NULL,
	"primary_kpi" text DEFAULT 'positive_reply_rate' NOT NULL,
	"variants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"winner_variant" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campaign_journeys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"campaign_id" uuid,
	"name" text NOT NULL,
	"trigger_type" text DEFAULT 'campaign_enrollment' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"test_mode" boolean DEFAULT true NOT NULL,
	"nodes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "journey_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"journey_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"contact_id" uuid,
	"current_node_id" text,
	"status" text DEFAULT 'running' NOT NULL,
	"test_mode" boolean DEFAULT true NOT NULL,
	"step_log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "knowledge_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"knowledge_asset_id" uuid NOT NULL,
	"service_offering_id" uuid,
	"asset_type" text NOT NULL,
	"chunk_index" integer NOT NULL,
	"content" text NOT NULL,
	"keywords" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_assets" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_assets" ADD COLUMN "industry" text;--> statement-breakpoint
ALTER TABLE "knowledge_assets" ADD COLUMN "access_level" text DEFAULT 'workspace' NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_assets" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_experiments" ADD CONSTRAINT "campaign_experiments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_experiments" ADD CONSTRAINT "campaign_experiments_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_experiments" ADD CONSTRAINT "campaign_experiments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_journeys" ADD CONSTRAINT "campaign_journeys_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_journeys" ADD CONSTRAINT "campaign_journeys_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_journeys" ADD CONSTRAINT "campaign_journeys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_runs" ADD CONSTRAINT "journey_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_runs" ADD CONSTRAINT "journey_runs_journey_id_campaign_journeys_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."campaign_journeys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_runs" ADD CONSTRAINT "journey_runs_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journey_runs" ADD CONSTRAINT "journey_runs_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_knowledge_asset_id_knowledge_assets_id_fk" FOREIGN KEY ("knowledge_asset_id") REFERENCES "public"."knowledge_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_service_offering_id_service_offerings_id_fk" FOREIGN KEY ("service_offering_id") REFERENCES "public"."service_offerings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_experiments_campaign" ON "campaign_experiments" USING btree ("organization_id","campaign_id");--> statement-breakpoint
CREATE INDEX "idx_journeys_org" ON "campaign_journeys" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "idx_journey_runs_org" ON "journey_runs" USING btree ("organization_id","journey_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_kb_chunk_idx" ON "knowledge_chunks" USING btree ("knowledge_asset_id","chunk_index");--> statement-breakpoint
CREATE INDEX "idx_kb_chunks_org_svc" ON "knowledge_chunks" USING btree ("organization_id","service_offering_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_chunks TO kan_app;
--> statement-breakpoint
ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON knowledge_chunks TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_journeys TO kan_app;
--> statement-breakpoint
ALTER TABLE campaign_journeys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON campaign_journeys TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON journey_runs TO kan_app;
--> statement-breakpoint
ALTER TABLE journey_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON journey_runs TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_experiments TO kan_app;
--> statement-breakpoint
ALTER TABLE campaign_experiments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON campaign_experiments TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());