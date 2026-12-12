CREATE TABLE "alert_email_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"rule" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "alert_email_deliveries" ADD CONSTRAINT "alert_email_deliveries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_email_deliveries" ADD CONSTRAINT "alert_email_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_alert_email_delivery" ON "alert_email_deliveries" USING btree ("user_id","event_key");--> statement-breakpoint
CREATE INDEX "idx_alert_email_due" ON "alert_email_deliveries" USING btree ("organization_id","status","next_attempt_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON alert_email_deliveries TO kan_app;
--> statement-breakpoint
ALTER TABLE alert_email_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON alert_email_deliveries TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
