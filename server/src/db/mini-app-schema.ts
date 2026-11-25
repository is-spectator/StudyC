export const MINI_APP_TABLES = ['study_mini_app_builds', 'study_mini_app_versions'] as const;
export const MINI_APP_OWNER_BODY = `
DECLARE app_owner uuid; app_set uuid; app_kind text; app_archived timestamptz; job_record record; build_record record; base_definition jsonb;
BEGIN
  SELECT user_id,study_set_id,kind,archived_at INTO app_owner,app_set,app_kind,app_archived FROM study_experiences WHERE id=NEW.app_id FOR SHARE;
  IF NOT FOUND OR app_owner IS DISTINCT FROM NEW.user_id OR app_set IS DISTINCT FROM NEW.study_set_id OR app_kind <> 'app' OR app_archived IS NOT NULL THEN
    RAISE EXCEPTION 'Mini App ownership mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO job_record FROM study_generation_jobs WHERE id=NEW.job_id FOR SHARE;
  IF NOT FOUND OR job_record.user_id IS DISTINCT FROM NEW.user_id OR job_record.study_set_id IS DISTINCT FROM NEW.study_set_id OR job_record.kind <> 'mini_app' THEN
    RAISE EXCEPTION 'Mini App generation mismatch' USING ERRCODE = '23514';
  END IF;
  IF NEW.base_version IS NOT NULL THEN
    SELECT definition INTO base_definition FROM study_mini_app_versions WHERE app_id=NEW.app_id AND version=NEW.base_version AND user_id=NEW.user_id AND study_set_id=NEW.study_set_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Mini App base version mismatch' USING ERRCODE = '23514'; END IF;
  END IF;
  IF job_record.input_snapshot->'config'->'baseDocument' IS DISTINCT FROM coalesce(base_definition,'null'::jsonb) THEN
    RAISE EXCEPTION 'Mini App immutable base mismatch' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'study_mini_app_versions' THEN
    SELECT * INTO build_record FROM study_mini_app_builds WHERE job_id=NEW.job_id;
    IF NOT FOUND OR build_record.app_id IS DISTINCT FROM NEW.app_id OR build_record.base_version IS DISTINCT FROM NEW.base_version OR job_record.status <> 'succeeded' OR NEW.definition IS DISTINCT FROM job_record.result THEN
      RAISE EXCEPTION 'Mini App version must materialize its successful build' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
`;
export const MINI_APP_IMMUTABLE_BODY = `
BEGIN
  RAISE EXCEPTION 'Mini App builds and versions are immutable' USING ERRCODE = '23514';
END;
`;
export const MINI_APP_SQL = `
ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app'));
CREATE TABLE study_mini_app_builds (
 job_id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,
 app_id uuid NOT NULL REFERENCES study_experiences(id) ON DELETE CASCADE,
 base_version integer CHECK(base_version>0),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 UNIQUE(job_id,user_id,study_set_id,app_id)
);
CREATE INDEX mini_app_builds_owner ON study_mini_app_builds(user_id,study_set_id,app_id,created_at DESC,job_id DESC);
CREATE TABLE study_mini_app_versions (
 app_id uuid NOT NULL,user_id uuid NOT NULL,study_set_id uuid NOT NULL,version integer NOT NULL CHECK(version>0),
 base_version integer CHECK(base_version>0 AND base_version<version),job_id uuid NOT NULL,
 definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object' AND octet_length(definition::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(app_id,version),UNIQUE(user_id,job_id),
 FOREIGN KEY(job_id,user_id,study_set_id,app_id) REFERENCES study_mini_app_builds(job_id,user_id,study_set_id,app_id) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(app_id,base_version) REFERENCES study_mini_app_versions(app_id,version)
);
ALTER TABLE study_mini_app_builds ADD CONSTRAINT mini_app_build_base FOREIGN KEY(app_id,base_version) REFERENCES study_mini_app_versions(app_id,version);
CREATE INDEX mini_app_versions_owner ON study_mini_app_versions(user_id,study_set_id,app_id,version DESC);
CREATE FUNCTION studyc_mini_app_owner() RETURNS trigger AS $$${MINI_APP_OWNER_BODY}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_mini_app_immutable() RETURNS trigger AS $$${MINI_APP_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER mini_app_owner BEFORE INSERT ON study_mini_app_builds FOR EACH ROW EXECUTE FUNCTION studyc_mini_app_owner();
CREATE TRIGGER mini_app_owner BEFORE INSERT ON study_mini_app_versions FOR EACH ROW EXECUTE FUNCTION studyc_mini_app_owner();
CREATE TRIGGER immutable_mini_app BEFORE UPDATE ON study_mini_app_builds FOR EACH ROW EXECUTE FUNCTION studyc_mini_app_immutable();
CREATE TRIGGER immutable_mini_app BEFORE UPDATE ON study_mini_app_versions FOR EACH ROW EXECUTE FUNCTION studyc_mini_app_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_mini_app_builds FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_mini_app_versions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
