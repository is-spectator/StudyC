export const CHAPTER_TABLES = [
  "study_chapter_summaries",
  "study_chapter_runs",
] as const;
export const CHAPTER_GUARD = `
BEGIN
 IF TG_TABLE_NAME='study_chapter_summaries' THEN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Chapter summary is immutable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=NEW.origin_attempt_id AND j.user_id=NEW.user_id AND j.study_set_id=NEW.study_set_id) THEN RAISE EXCEPTION 'Chapter origin mismatch' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM study_material_versions v WHERE v.material_id=NEW.material_id AND v.version=NEW.version AND v.user_id=NEW.user_id AND v.study_set_id=NEW.study_set_id) THEN RAISE EXCEPTION 'Chapter owner mismatch' USING ERRCODE='23514'; END IF;
 ELSE
  IF TG_OP='UPDATE' AND (NEW.attempt_id,NEW.job_id,NEW.user_id,NEW.study_set_id,NEW.chapter_key,NEW.cache_key) IS DISTINCT FROM (OLD.attempt_id,OLD.job_id,OLD.user_id,OLD.study_set_id,OLD.chapter_key,OLD.cache_key) THEN RAISE EXCEPTION 'Chapter task identity is immutable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=NEW.attempt_id AND j.id=NEW.job_id AND j.user_id=NEW.user_id AND j.study_set_id=NEW.study_set_id) THEN RAISE EXCEPTION 'Chapter task owner mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;`;
export const CHAPTER_SQL = `
CREATE TABLE study_chapter_summaries(
 cache_key text PRIMARY KEY CHECK(cache_key~'^[a-f0-9]{64}$'),chapter_key text NOT NULL CHECK(chapter_key~'^[a-f0-9]{64}$'),
 user_id uuid NOT NULL,study_set_id uuid NOT NULL,material_id uuid NOT NULL,version integer NOT NULL,
 input_sha256 text NOT NULL CHECK(input_sha256~'^[a-f0-9]{64}$'),result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),result_sha256 text NOT NULL CHECK(result_sha256~'^[a-f0-9]{64}$'),
 origin_attempt_id uuid NOT NULL REFERENCES study_generation_attempts(id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(material_id,version) REFERENCES study_material_versions(material_id,version) ON DELETE CASCADE
);
CREATE TABLE study_chapter_runs(
 attempt_id uuid NOT NULL REFERENCES study_generation_attempts(id) ON DELETE CASCADE,job_id uuid NOT NULL REFERENCES study_generation_jobs(id) ON DELETE CASCADE,
 user_id uuid NOT NULL,study_set_id uuid NOT NULL,chapter_key text NOT NULL CHECK(chapter_key~'^[a-f0-9]{64}$'),cache_key text NOT NULL CHECK(cache_key~'^[a-f0-9]{64}$'),
 status text NOT NULL CHECK(status IN('running','succeeded','cached','failed','cancelled')),error_code text CHECK(error_code~'^[a-z_]{1,80}$'),started_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,
 PRIMARY KEY(attempt_id,chapter_key)
);
CREATE INDEX study_chapter_runs_job ON study_chapter_runs(job_id,attempt_id);
CREATE FUNCTION studyc_chapter_guard() RETURNS trigger AS $$${CHAPTER_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_chapter_summaries FOR EACH ROW EXECUTE FUNCTION studyc_chapter_guard();
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_chapter_runs FOR EACH ROW EXECUTE FUNCTION studyc_chapter_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_chapter_summaries FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_chapter_runs FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
