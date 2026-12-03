export const LEARNER_TABLES = [
  "study_learners",
  "study_learner_card_versions",
] as const;
export const LEARNER_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='study_learner_card_versions' AND NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'Learner card history is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='study_learners' THEN
   IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'Learner identity and version are immutable' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 IF TG_OP='INSERT' AND TG_TABLE_NAME='study_learner_card_versions' THEN
  IF NOT EXISTS(SELECT 1 FROM study_learners l WHERE l.id=NEW.learner_id
   AND l.user_id=NEW.user_id AND l.version=NEW.version AND l.fields=NEW.fields
   AND l.source=NEW.source AND l.confirmed=NEW.confirmed) THEN
   RAISE EXCEPTION 'Learner card snapshot ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;
export const LEARNER_SQL = `
CREATE TABLE study_learners(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
 version integer NOT NULL CHECK(version>0),
 fields jsonb NOT NULL CHECK(jsonb_typeof(fields)='object'),
 source text NOT NULL CHECK(source='parent'),confirmed boolean NOT NULL CHECK(confirmed),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,user_id)
);
CREATE TABLE study_learner_card_versions(
 learner_id uuid NOT NULL,user_id uuid NOT NULL,
 version integer NOT NULL CHECK(version>0),
 fields jsonb NOT NULL CHECK(jsonb_typeof(fields)='object'),
 source text NOT NULL CHECK(source='parent'),confirmed boolean NOT NULL CHECK(confirmed),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(learner_id,version),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE
);
CREATE FUNCTION studyc_learner_guard() RETURNS trigger AS $$${LEARNER_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER learner_identity BEFORE UPDATE ON study_learners FOR EACH ROW EXECUTE FUNCTION studyc_learner_guard();
CREATE TRIGGER immutable_history BEFORE INSERT OR UPDATE ON study_learner_card_versions FOR EACH ROW EXECUTE FUNCTION studyc_learner_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_learners FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_learner_card_versions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
