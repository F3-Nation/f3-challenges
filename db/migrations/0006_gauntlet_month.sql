CREATE TABLE "gauntlet_month" (
	"season_id" text NOT NULL,
	"month" text NOT NULL,
	"ao_ids" text[] NOT NULL,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gauntlet_month_season_id_month_pk" PRIMARY KEY("season_id","month"),
	CONSTRAINT "gauntlet_month_month_ck" CHECK ("gauntlet_month"."month" ~ '^[0-9]{4}-[0-9]{2}$')
);
--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "gauntlet_aos" text[];--> statement-breakpoint
ALTER TABLE "gauntlet_month" ADD CONSTRAINT "gauntlet_month_season_id_season_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."season"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- A locked month's list never changes: forbid_change() is from 0001.
CREATE TRIGGER gauntlet_month_no_change BEFORE UPDATE OR DELETE ON "gauntlet_month"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER gauntlet_month_no_truncate BEFORE TRUNCATE ON "gauntlet_month"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
