ALTER TABLE "score_overrides" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "score_overrides" ADD COLUMN "released_by" uuid;--> statement-breakpoint
ALTER TABLE "lead_score_snapshots" ADD COLUMN "computed_score" integer;--> statement-breakpoint
ALTER TABLE "lead_score_snapshots" ADD COLUMN "override_id" uuid;--> statement-breakpoint
ALTER TABLE "score_overrides" ADD CONSTRAINT "score_overrides_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;