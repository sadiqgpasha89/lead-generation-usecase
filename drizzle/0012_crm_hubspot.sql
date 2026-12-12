CREATE TABLE "crm_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"credential_fingerprint" text NOT NULL,
	"connected_by" uuid,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "crm_object_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_direction" text,
	"synced_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "crm_connections" ADD CONSTRAINT "crm_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_connections" ADD CONSTRAINT "crm_connections_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_object_mappings" ADD CONSTRAINT "crm_object_mappings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_object_mappings" ADD CONSTRAINT "crm_object_mappings_account_id_target_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."target_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_crm_connection_org" ON "crm_connections" USING btree ("organization_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_crm_connection_credential" ON "crm_connections" USING btree ("provider","credential_fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_crm_mapping_account" ON "crm_object_mappings" USING btree ("organization_id","provider","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_crm_mapping_external" ON "crm_object_mappings" USING btree ("organization_id","provider","external_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_connections, crm_object_mappings TO kan_app;
--> statement-breakpoint
ALTER TABLE crm_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE crm_object_mappings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON crm_connections TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
CREATE POLICY tenant_isolation ON crm_object_mappings TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
