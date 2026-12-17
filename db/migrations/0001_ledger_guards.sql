CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: add a void or a new version instead', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE TRIGGER ledger_entry_no_change BEFORE UPDATE OR DELETE ON "ledger_entry"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER ledger_entry_no_truncate BEFORE TRUNCATE ON "ledger_entry"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER activity_rule_no_change BEFORE UPDATE OR DELETE ON "activity_rule"
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER activity_rule_no_truncate BEFORE TRUNCATE ON "activity_rule"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE FUNCTION ledger_entry_prepare() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE orig "ledger_entry"%ROWTYPE;
BEGIN
  IF NEW.kind = 'void' THEN
    SELECT * INTO orig FROM "ledger_entry" WHERE id = NEW.voids_id;
    IF NOT FOUND OR orig.kind = 'void' THEN
      RAISE EXCEPTION 'a void must point at a credit, progress or adjust row';
    END IF;
    -- The database, not the app, decides what a void cancels.
    NEW.season_id := orig.season_id;
    NEW.pax_id := orig.pax_id;
    NEW.activity_id := orig.activity_id;
    NEW.rule_id := orig.rule_id;
    NEW.ao_id := orig.ao_id;
    NEW.activity_date := orig.activity_date;
    NEW.event_instance_id := orig.event_instance_id;
    NEW.claim_key := orig.claim_key;
    NEW.attempt := orig.attempt;
    NEW.points := -orig.points;
    NEW.quantity := -orig.quantity;
  ELSIF NEW.claim_key IS NOT NULL THEN
    SELECT count(*) INTO NEW.attempt FROM "ledger_entry"
      WHERE claim_key = NEW.claim_key AND kind = 'void';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ledger_entry_prepare BEFORE INSERT ON "ledger_entry"
  FOR EACH ROW EXECUTE FUNCTION ledger_entry_prepare();
--> statement-breakpoint
CREATE FUNCTION activity_rule_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT kind = 'counter' FROM "activity" WHERE id = NEW.activity_id)
     IS DISTINCT FROM (NEW.target IS NOT NULL) THEN
    RAISE EXCEPTION 'a counter needs a target, and only a counter has one';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER activity_rule_target BEFORE INSERT ON "activity_rule"
  FOR EACH ROW EXECUTE FUNCTION activity_rule_target();
--> statement-breakpoint
CREATE FUNCTION activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE has_rule boolean := EXISTS (
  SELECT 1 FROM "activity_rule" WHERE activity_id = NEW.id);
BEGIN
  IF NEW.status = 'published' AND NOT has_rule THEN
    RAISE EXCEPTION 'set points before publishing';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind AND has_rule THEN
    RAISE EXCEPTION 'the type cannot change once points are set';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER activity_guard BEFORE INSERT OR UPDATE ON "activity"
  FOR EACH ROW EXECUTE FUNCTION activity_guard();
