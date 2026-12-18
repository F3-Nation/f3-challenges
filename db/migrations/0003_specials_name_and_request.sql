ALTER TABLE "activity" ADD COLUMN "request_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_name_unq" ON "activity" USING btree ("season_id",lower("name"));--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_request_unq" UNIQUE("request_id");