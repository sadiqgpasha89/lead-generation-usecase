CREATE TABLE "auth_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"auth_subject" text,
	"email_hash" text,
	"network_prefix" text,
	"detail" text
);
--> statement-breakpoint
CREATE INDEX "idx_auth_events_subject" ON "auth_events" USING btree ("auth_subject","at");--> statement-breakpoint
CREATE INDEX "idx_auth_events_at" ON "auth_events" USING btree ("at");