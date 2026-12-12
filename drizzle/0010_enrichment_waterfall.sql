CREATE TABLE "enrichment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"run_key" text NOT NULL,
	"provider_id" text NOT NULL,
	"stage" text NOT NULL,
	"status" text NOT NULL,
	"records_returned" integer DEFAULT 0 NOT NULL,
	"records_accepted" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_by" uuid
);
--> statement-breakpoint
CREATE TABLE "enrichment_waterfall_steps" (
	"organization_id" uuid NOT NULL,
	"provider_id" text NOT NULL,
	"position" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enrichment_waterfall_steps_organization_id_provider_id_pk" PRIMARY KEY("organization_id","provider_id")
);
--> statement-breakpoint
ALTER TABLE "enrichment_attempts" ADD CONSTRAINT "enrichment_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment_attempts" ADD CONSTRAINT "enrichment_attempts_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment_attempts" ADD CONSTRAINT "enrichment_attempts_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment_waterfall_steps" ADD CONSTRAINT "enrichment_waterfall_steps_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment_waterfall_steps" ADD CONSTRAINT "enrichment_waterfall_steps_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_enrichment_attempt" ON "enrichment_attempts" USING btree ("organization_id","account_id","run_key","provider_id","stage");--> statement-breakpoint
CREATE INDEX "idx_enrichment_attempts_org" ON "enrichment_attempts" USING btree ("organization_id","started_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON enrichment_waterfall_steps TO kan_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON enrichment_attempts TO kan_app;
--> statement-breakpoint
ALTER TABLE enrichment_waterfall_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE enrichment_attempts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON enrichment_waterfall_steps TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON enrichment_attempts TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
