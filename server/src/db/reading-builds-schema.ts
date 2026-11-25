export const READING_BUILDS_TABLES = ['study_reading_builds'] as const;
export const READING_BUILDS_OWNER_BODY = `
DECLARE job_record record; reading_record record; expected_sources jsonb;
BEGIN
  SELECT * INTO job_record FROM study_generation_jobs WHERE id=NEW.job_id FOR SHARE;
  IF NOT FOUND OR job_record.user_id IS DISTINCT FROM NEW.user_id OR job_record.study_set_id IS DISTINCT FROM NEW.study_set_id OR job_record.kind <> 'read_article' THEN
    RAISE EXCEPTION 'Reading build ownership mismatch' USING ERRCODE='23514';
  END IF;
  IF NEW.reading_id IS NOT NULL THEN
    SELECT * INTO reading_record FROM study_experiences WHERE id=NEW.reading_id FOR SHARE;
    IF NOT FOUND OR reading_record.user_id IS DISTINCT FROM NEW.user_id OR reading_record.study_set_id IS DISTINCT FROM NEW.study_set_id OR reading_record.kind <> 'reading' OR reading_record.archived_at IS NOT NULL OR job_record.status <> 'succeeded' THEN
      RAISE EXCEPTION 'Reading materialization ownership mismatch' USING ERRCODE='23514';
    END IF;
    SELECT jsonb_agg(jsonb_build_object('materialId',source->'materialId','title',source->'title','body',source->'body','version',source->'version') ORDER BY ordinal)
      INTO expected_sources FROM jsonb_array_elements(job_record.input_snapshot->'sources') WITH ORDINALITY AS snapshots(source,ordinal);
    IF reading_record.source_snapshots IS DISTINCT FROM expected_sources OR reading_record.data->>'body' IS NULL OR reading_record.data->>'position' IS DISTINCT FROM '0' THEN
      RAISE EXCEPTION 'Reading materialization must retain original sources' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
`;
export const READING_BUILDS_IMMUTABLE_BODY = `
BEGIN
  IF NEW.job_id IS DISTINCT FROM OLD.job_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.study_set_id IS DISTINCT FROM OLD.study_set_id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR OLD.reading_id IS NOT NULL OR NEW.reading_id IS NULL THEN
    RAISE EXCEPTION 'Reading build identity is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
`;
export const READING_BUILDS_SQL = `
ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade','read_article'));
CREATE TABLE study_reading_builds (
 job_id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,
 reading_id uuid UNIQUE REFERENCES study_experiences(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE
);
CREATE INDEX reading_builds_owner ON study_reading_builds(user_id,study_set_id,created_at DESC,job_id DESC);
CREATE FUNCTION studyc_reading_build_owner() RETURNS trigger AS $$${READING_BUILDS_OWNER_BODY}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_reading_build_immutable() RETURNS trigger AS $$${READING_BUILDS_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER reading_build_owner BEFORE INSERT OR UPDATE ON study_reading_builds FOR EACH ROW EXECUTE FUNCTION studyc_reading_build_owner();
CREATE TRIGGER immutable_reading_build BEFORE UPDATE ON study_reading_builds FOR EACH ROW EXECUTE FUNCTION studyc_reading_build_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_reading_builds FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
