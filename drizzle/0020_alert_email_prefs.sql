CREATE TABLE "alert_email_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"muted_rules" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "alert_email_preferences" ADD CONSTRAINT "alert_email_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_email_preferences" ADD CONSTRAINT "alert_email_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_alert_email_pref" ON "alert_email_preferences" USING btree ("organization_id","user_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON alert_email_preferences TO kan_app;
--> statement-breakpoint
ALTER TABLE alert_email_preferences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON alert_email_preferences TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
