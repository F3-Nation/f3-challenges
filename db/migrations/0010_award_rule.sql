ALTER TABLE "activity" ADD COLUMN "award" jsonb;--> statement-breakpoint
-- By hand: seasons loaded before this column keep the three awards the app has always paid.
UPDATE "activity" SET "award" = '{"label": "6 Pack", "kind": "days", "period": "week", "weekdays": [1, 2, 3, 4, 5, 6], "need": 6}'::jsonb WHERE "kind" = 'award' AND "slug" = 'six-pack' AND "award" IS NULL;--> statement-breakpoint
UPDATE "activity" SET "award" = '{"label": "Gauntlet", "kind": "aos", "period": "month", "replaces": "gauntlet-modified"}'::jsonb WHERE "kind" = 'award' AND "slug" = 'gauntlet' AND "award" IS NULL;--> statement-breakpoint
UPDATE "activity" SET "award" = '{"label": "Modified Gauntlet", "kind": "aos", "period": "season"}'::jsonb WHERE "kind" = 'award' AND "slug" = 'gauntlet-modified' AND "award" IS NULL;
