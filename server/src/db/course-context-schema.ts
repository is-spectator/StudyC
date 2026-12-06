export const COURSE_CONTEXT_TABLES = ["study_course_context_snapshots"] as const;

/** A frozen input artifact, not another learner or knowledge-state store. */
export const COURSE_CONTEXT_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN
  RAISE EXCEPTION 'Course context snapshots are immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.snapshot->>'schemaVersion' IS DISTINCT FROM NEW.schema_version
  OR NEW.snapshot->>'ownerId' IS DISTINCT FROM NEW.user_id::text
  OR NEW.snapshot->'learner'->>'id' IS DISTINCT FROM NEW.learner_id::text
  OR NEW.snapshot->'material'->>'studySetId' IS DISTINCT FROM NEW.study_set_id::text
  OR NEW.snapshot->'material'->>'id' IS DISTINCT FROM NEW.material_id::text
  OR NEW.snapshot->'material'->>'version' IS DISTINCT FROM NEW.material_version::text THEN
  RAISE EXCEPTION 'Course context snapshot binding mismatch' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(
  SELECT 1 FROM study_material_versions v
  WHERE v.material_id=NEW.material_id AND v.version=NEW.material_version
   AND v.user_id=NEW.user_id AND v.study_set_id=NEW.study_set_id
   AND v.body=NEW.snapshot->'material'->>'body'
   AND v.title=NEW.snapshot->'material'->>'title'
 ) THEN
  RAISE EXCEPTION 'Course context material ownership or version mismatch' USING ERRCODE='23514';
 END IF;
 IF NEW.snapshot->'learner'->>'cardVersion' IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM study_learner_card_versions v
  WHERE v.learner_id=NEW.learner_id AND v.user_id=NEW.user_id
   AND v.version::text=NEW.snapshot->'learner'->>'cardVersion'
   AND v.fields=NEW.snapshot->'learner'->'fields'
   AND v.source=NEW.snapshot->'learner'->>'source'
   AND to_jsonb(v.confirmed)=NEW.snapshot->'learner'->'confirmed'
 ) THEN
  RAISE EXCEPTION 'Course context learner card version mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;`;

export const COURSE_CONTEXT_SQL = `
CREATE TABLE study_course_context_snapshots(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL,study_set_id uuid NOT NULL,material_id uuid NOT NULL,
 material_version integer NOT NULL CHECK(material_version>0),
 schema_version text NOT NULL CHECK(schema_version='om-001.context.v1'),
 content_sha256 text NOT NULL CHECK(content_sha256~'^[a-f0-9]{64}$'),
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,content_sha256),UNIQUE(id,user_id),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(material_id,material_version) REFERENCES study_material_versions(material_id,version) ON DELETE CASCADE
);
CREATE FUNCTION studyc_course_context_guard() RETURNS trigger AS $$${COURSE_CONTEXT_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER course_context_guard BEFORE INSERT OR UPDATE ON study_course_context_snapshots
 FOR EACH ROW EXECUTE FUNCTION studyc_course_context_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_course_context_snapshots
 FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
