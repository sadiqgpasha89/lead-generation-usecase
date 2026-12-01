CREATE TABLE "agent_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"prompt_version" text NOT NULL,
	"model" text NOT NULL,
	"dataset_name" text NOT NULL,
	"sample_count" integer NOT NULL,
	"pass_count" integer NOT NULL,
	"groundedness_score" numeric(4, 3) NOT NULL,
	"schema_validity_rate" numeric(4, 3) NOT NULL,
	"avg_latency_ms" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"evaluated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attribution_touches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"account_id" uuid NOT NULL,
	"contact_id" uuid,
	"campaign_id" uuid,
	"signal_id" uuid,
	"opportunity_id" uuid,
	"touch_type" text NOT NULL,
	"channel" text NOT NULL,
	"source_name" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_evaluations" ADD CONSTRAINT "agent_evaluations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_evaluations" ADD CONSTRAINT "agent_evaluations_evaluated_by_users_id_fk" FOREIGN KEY ("evaluated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribution_touches" ADD CONSTRAINT "attribution_touches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribution_touches" ADD CONSTRAINT "attribution_touches_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribution_touches" ADD CONSTRAINT "attribution_touches_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribution_touches" ADD CONSTRAINT "attribution_touches_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribution_touches" ADD CONSTRAINT "attribution_touches_signal_id_buying_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."buying_signals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribution_touches" ADD CONSTRAINT "attribution_touches_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_agent_evals_org" ON "agent_evaluations" USING btree ("organization_id","agent_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_attribution_touch_idem" ON "attribution_touches" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_attribution_account" ON "attribution_touches" USING btree ("organization_id","account_id","occurred_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_evaluations TO kan_app;
--> statement-breakpoint
ALTER TABLE agent_evaluations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON agent_evaluations TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON attribution_touches TO kan_app;
--> statement-breakpoint
ALTER TABLE attribution_touches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON attribution_touches TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());