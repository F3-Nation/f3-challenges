ALTER TABLE "season" ADD COLUMN "grace_days" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
-- A season loaded before this keeps its last loggable day, endsOn + backfill_days - 1.
-- The pilot (backfill 1) gets 0, so it ends 12.30 and never hides 2027.
UPDATE "season" SET "grace_days" = greatest("backfill_days" - 1, 0);--> statement-breakpoint
ALTER TABLE "season" ADD CONSTRAINT "season_grace_ck" CHECK ("season"."grace_days" >= 0);
