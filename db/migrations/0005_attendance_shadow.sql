CREATE TABLE "attendance_hold" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"rows" integer NOT NULL,
	"workouts" jsonb NOT NULL,
	"held_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" text
);
--> statement-breakpoint
CREATE TABLE "event_attendance" (
	"event_instance_id" integer NOT NULL,
	"pax_id" text NOT NULL,
	"ao_id" text NOT NULL,
	"event_date" date NOT NULL,
	"role" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "event_attendance_event_instance_id_pax_id_role_pk" PRIMARY KEY("event_instance_id","pax_id","role"),
	CONSTRAINT "event_attendance_role_ck" CHECK ("event_attendance"."role" in ('pax','q','co_q'))
);
--> statement-breakpoint
ALTER TABLE "season" ADD COLUMN "autopilot" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "season" ADD COLUMN "autopilot_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_pax_id_pax_id_fk" FOREIGN KEY ("pax_id") REFERENCES "public"."pax"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_ao_id_ao_id_fk" FOREIGN KEY ("ao_id") REFERENCES "public"."ao"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_attendance_date_idx" ON "event_attendance" USING btree ("event_date");--> statement-breakpoint
ALTER TABLE "season" ADD CONSTRAINT "season_autopilot_ck" CHECK ("season"."autopilot" in ('off','shadow','on'));