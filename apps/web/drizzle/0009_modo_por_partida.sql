ALTER TABLE "cot_armado" ADD COLUMN "modo" text DEFAULT 'GENERAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "cot_armado" ADD COLUMN "alternativas" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cot_partidas" ADD COLUMN "moneda" text;--> statement-breakpoint
ALTER TABLE "cot_partidas" ADD COLUMN "asesoria_pct" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "cot_partidas" ADD CONSTRAINT "cot_partidas_asesoria_pct_rango" CHECK ("cot_partidas"."asesoria_pct" BETWEEN 0 AND 100);