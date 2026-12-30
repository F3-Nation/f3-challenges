CREATE TABLE "weigh_in" (
	"id" text PRIMARY KEY NOT NULL,
	"activity_id" text NOT NULL,
	"pax_id" text NOT NULL,
	"is_start" boolean NOT NULL,
	"day" date NOT NULL,
	"pounds" numeric(4, 1) NOT NULL,
	CONSTRAINT "weigh_in_pounds_ck" CHECK ("weigh_in"."pounds" between 80 and 700)
);
--> statement-breakpoint
ALTER TABLE "activity" ADD COLUMN "weight_loss" integer;--> statement-breakpoint
ALTER TABLE "weigh_in" ADD CONSTRAINT "weigh_in_activity_id_activity_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activity"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weigh_in" ADD CONSTRAINT "weigh_in_pax_id_pax_id_fk" FOREIGN KEY ("pax_id") REFERENCES "public"."pax"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "weigh_in_start_unq" ON "weigh_in" USING btree ("activity_id","pax_id") WHERE "weigh_in"."is_start";--> statement-breakpoint
CREATE UNIQUE INDEX "weigh_in_day_unq" ON "weigh_in" USING btree ("activity_id","pax_id","day") WHERE not "weigh_in"."is_start";--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_weight_loss_ck" CHECK ("activity"."weight_loss" is null or ("activity"."kind" = 'claim' and "activity"."weight_loss" between 1 and 100));