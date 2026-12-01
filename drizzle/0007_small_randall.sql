CREATE TABLE "abm_list_accounts" (
	"organization_id" uuid NOT NULL,
	"abm_list_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"notes" text,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "abm_list_accounts_abm_list_id_account_id_pk" PRIMARY KEY("abm_list_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "abm_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tier" text DEFAULT 'tier_1' NOT NULL,
	"service_offering_id" uuid,
	"objective" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitor_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"domain" text,
	"positioning" text NOT NULL,
	"strengths" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"differentiators" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_url" text,
	"last_verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"event_type" text DEFAULT 'webinar' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"service_offering_id" uuid,
	"market_code" text DEFAULT 'IN' NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"registration_form_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo_content_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"target_keyword" text NOT NULL,
	"service_offering_id" uuid,
	"funnel_stage" text DEFAULT 'awareness' NOT NULL,
	"target_month" text NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "abm_list_accounts" ADD CONSTRAINT "abm_list_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abm_list_accounts" ADD CONSTRAINT "abm_list_accounts_abm_list_id_abm_lists_id_fk" FOREIGN KEY ("abm_list_id") REFERENCES "public"."abm_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abm_list_accounts" ADD CONSTRAINT "abm_list_accounts_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abm_lists" ADD CONSTRAINT "abm_lists_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abm_lists" ADD CONSTRAINT "abm_lists_service_offering_id_service_offerings_id_fk" FOREIGN KEY ("service_offering_id") REFERENCES "public"."service_offerings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "abm_lists" ADD CONSTRAINT "abm_lists_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_profiles" ADD CONSTRAINT "competitor_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_profiles" ADD CONSTRAINT "competitor_profiles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_service_offering_id_service_offerings_id_fk" FOREIGN KEY ("service_offering_id") REFERENCES "public"."service_offerings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_registration_form_id_inbound_forms_id_fk" FOREIGN KEY ("registration_form_id") REFERENCES "public"."inbound_forms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_content_plans" ADD CONSTRAINT "seo_content_plans_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_content_plans" ADD CONSTRAINT "seo_content_plans_service_offering_id_service_offerings_id_fk" FOREIGN KEY ("service_offering_id") REFERENCES "public"."service_offerings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo_content_plans" ADD CONSTRAINT "seo_content_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_abm_accounts_org" ON "abm_list_accounts" USING btree ("organization_id","abm_list_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_abm_list_name" ON "abm_lists" USING btree ("organization_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_competitor_org_name" ON "competitor_profiles" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "idx_marketing_events_org" ON "marketing_events" USING btree ("organization_id","starts_at");--> statement-breakpoint
CREATE INDEX "idx_seo_plans_org" ON "seo_content_plans" USING btree ("organization_id","target_month");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON abm_lists TO kan_app;
--> statement-breakpoint
ALTER TABLE abm_lists ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON abm_lists TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON abm_list_accounts TO kan_app;
--> statement-breakpoint
ALTER TABLE abm_list_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON abm_list_accounts TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON competitor_profiles TO kan_app;
--> statement-breakpoint
ALTER TABLE competitor_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON competitor_profiles TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON marketing_events TO kan_app;
--> statement-breakpoint
ALTER TABLE marketing_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON marketing_events TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON seo_content_plans TO kan_app;
--> statement-breakpoint
ALTER TABLE seo_content_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON seo_content_plans TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());