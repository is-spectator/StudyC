export const METRICS_TABLES = ["study_slim_events"] as const;
export const METRICS_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Learning events are immutable' USING ERRCODE='23514'; END IF;
 IF NEW.study_set_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_sets WHERE id=NEW.study_set_id AND user_id=NEW.user_id) THEN RAISE EXCEPTION 'Learning event owner mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;`;
export const METRICS_SQL = `CREATE TABLE study_slim_events(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,operation_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN('upload_started','upload_succeeded','upload_failed','upload_unknown','learning_visit')),
 study_set_id uuid REFERENCES study_sets(id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,operation_id,kind)
);
CREATE INDEX study_slim_events_time ON study_slim_events(created_at,kind,user_id);
CREATE FUNCTION studyc_slim_metrics_guard() RETURNS trigger AS $$${METRICS_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_slim_events FOR EACH ROW EXECUTE FUNCTION studyc_slim_metrics_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_slim_events FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`;
