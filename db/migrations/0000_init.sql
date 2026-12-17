CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "activity" (
	"id" text PRIMARY KEY NOT NULL,
	"season_id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"hint" text DEFAULT '' NOT NULL,
	"section" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"ao_kind" text,
	"is_post" boolean DEFAULT false NOT NULL,
	"note_required" boolean DEFAULT false NOT NULL,
	"unit" text,
	"starts_on" date,
	"ends_on" date,
	"sort" integer DEFAULT 0 NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_kind_ck" CHECK ("activity"."kind" in ('claim','counter','award')),
	CONSTRAINT "activity_status_ck" CHECK ("activity"."status" in ('draft','published','retired')),
	CONSTRAINT "activity_unit_ck" CHECK (("activity"."kind" = 'counter') = ("activity"."unit" is not null))
);
--> statement-breakpoint
CREATE TABLE "activity_rule" (
	"id" text PRIMARY KEY NOT NULL,
	"activity_id" text NOT NULL,
	"version" integer NOT NULL,
	"points" integer NOT NULL,
	"cap_count" integer DEFAULT 1 NOT NULL,
	"cap_period" text NOT NULL,
	"per_ao" boolean DEFAULT false NOT NULL,
	"season_cap" integer,
	"target" numeric,
	"effective_from" date NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_points_ck" CHECK ("activity_rule"."points" between 0 and 100),
	CONSTRAINT "rule_target_ck" CHECK ("activity_rule"."target" > 0),
	CONSTRAINT "rule_cap_ck" CHECK ("activity_rule"."cap_count" between 1 and 20),
	CONSTRAINT "rule_period_ck" CHECK ("activity_rule"."cap_period" in ('day','week','month','season'))
);
--> statement-breakpoint
CREATE TABLE "ao" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'regular' NOT NULL,
	"f3_org_id" integer,
	"in_gauntlet" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ao_name_unique" UNIQUE("name"),
	CONSTRAINT "ao_f3OrgId_unique" UNIQUE("f3_org_id"),
	CONSTRAINT "ao_kind_ck" CHECK ("ao"."kind" in ('regular','black_ops','outpost'))
);
--> statement-breakpoint
CREATE TABLE "ledger_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"season_id" text NOT NULL,
	"pax_id" text NOT NULL,
	"activity_id" text,
	"rule_id" text,
	"ao_id" text,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"activity_date" date NOT NULL,
	"quantity" numeric DEFAULT 1 NOT NULL,
	"points" integer NOT NULL,
	"claim_key" text,
	"attempt" integer DEFAULT 0 NOT NULL,
	"voids_id" text,
	"event_instance_id" integer,
	"note" text,
	"actor" text NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entry_requestId_unique" UNIQUE("request_id"),
	CONSTRAINT "ledger_kind_ck" CHECK ("ledger_entry"."kind" in ('credit','progress','adjust','void')),
	CONSTRAINT "ledger_credit_ck" CHECK ("ledger_entry"."kind" <> 'credit' or ("ledger_entry"."claim_key" is not null and "ledger_entry"."rule_id" is not null and "ledger_entry"."activity_id" is not null)),
	CONSTRAINT "ledger_progress_ck" CHECK ("ledger_entry"."kind" <> 'progress' or ("ledger_entry"."points" = 0 and "ledger_entry"."activity_id" is not null)),
	CONSTRAINT "ledger_adjust_ck" CHECK ("ledger_entry"."kind" <> 'adjust' or length(coalesce("ledger_entry"."note", '')) > 0),
	CONSTRAINT "ledger_void_ck" CHECK (("ledger_entry"."kind" = 'void') = ("ledger_entry"."voids_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "pax" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"f3_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pax_f3UserId_unique" UNIQUE("f3_user_id"),
	CONSTRAINT "pax_status_ck" CHECK ("pax"."status" in ('pending','active','hidden'))
);
--> statement-breakpoint
CREATE TABLE "pax_token" (
	"id" text PRIMARY KEY NOT NULL,
	"pax_id" text NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "pax_token_tokenHash_unique" UNIQUE("token_hash"),
	CONSTRAINT "pax_token_kind_ck" CHECK ("pax_token"."kind" in ('link','code','session'))
);
--> statement-breakpoint
CREATE TABLE "rate_limit" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "rate_limit_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "season" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"timezone" text DEFAULT 'America/Chicago' NOT NULL,
	"backfill_days" integer DEFAULT 7 NOT NULL,
	"tiers" jsonb NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_season_id_season_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."season"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_rule" ADD CONSTRAINT "activity_rule_activity_id_activity_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activity"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_season_id_season_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."season"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_pax_id_pax_id_fk" FOREIGN KEY ("pax_id") REFERENCES "public"."pax"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_activity_id_activity_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activity"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_rule_id_activity_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."activity_rule"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_ao_id_ao_id_fk" FOREIGN KEY ("ao_id") REFERENCES "public"."ao"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_voids_id_ledger_entry_id_fk" FOREIGN KEY ("voids_id") REFERENCES "public"."ledger_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pax_token" ADD CONSTRAINT "pax_token_pax_id_pax_id_fk" FOREIGN KEY ("pax_id") REFERENCES "public"."pax"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_slug_unq" ON "activity" USING btree ("season_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_rule_version_unq" ON "activity_rule" USING btree ("activity_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_claim_unq" ON "ledger_entry" USING btree ("claim_key","attempt") WHERE "ledger_entry"."kind" = 'credit';--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_void_unq" ON "ledger_entry" USING btree ("voids_id");--> statement-breakpoint
CREATE INDEX "ledger_pax_idx" ON "ledger_entry" USING btree ("season_id","pax_id","activity_date");--> statement-breakpoint
CREATE UNIQUE INDEX "pax_name_unq" ON "pax" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "pax_token_pax_idx" ON "pax_token" USING btree ("pax_id");