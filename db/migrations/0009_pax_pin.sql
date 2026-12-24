CREATE TABLE "pax_pin" (
	"pax_id" text NOT NULL,
	"pinned_pax_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pax_pin_pax_id_pinned_pax_id_pk" PRIMARY KEY("pax_id","pinned_pax_id"),
	CONSTRAINT "pax_pin_self_ck" CHECK ("pax_pin"."pax_id" <> "pax_pin"."pinned_pax_id")
);
--> statement-breakpoint
ALTER TABLE "pax_pin" ADD CONSTRAINT "pax_pin_pax_id_pax_id_fk" FOREIGN KEY ("pax_id") REFERENCES "public"."pax"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pax_pin" ADD CONSTRAINT "pax_pin_pinned_pax_id_pax_id_fk" FOREIGN KEY ("pinned_pax_id") REFERENCES "public"."pax"("id") ON DELETE no action ON UPDATE no action;