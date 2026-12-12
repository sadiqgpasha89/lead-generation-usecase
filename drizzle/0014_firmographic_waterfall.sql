ALTER TABLE "enrichment_waterfall_steps" ADD COLUMN "capability" text DEFAULT 'contacts' NOT NULL;--> statement-breakpoint
ALTER TABLE "enrichment_waterfall_steps" DROP CONSTRAINT "enrichment_waterfall_steps_organization_id_provider_id_pk";--> statement-breakpoint
ALTER TABLE "enrichment_waterfall_steps" ADD CONSTRAINT "enrichment_waterfall_steps_organization_id_capability_provider_id_pk" PRIMARY KEY("organization_id","capability","provider_id");
