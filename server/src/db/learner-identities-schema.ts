export const LEARNER_IDENTITY_TABLES = ["study_learner_identities"] as const;
export const LEARNER_IDENTITY_GUARD = `
BEGIN
 IF TG_TABLE_NAME='study_classroom_sessions' AND TG_OP='INSERT' THEN
  IF NEW.learner_id IS NULL THEN
   RAISE EXCEPTION 'New classrooms require a learner identity' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='UPDATE' AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Learner identity is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;`;
export const LEARNER_IDENTITY_SQL = `
CREATE TABLE study_learner_identities(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(id,user_id)
);
-- Existing confirmed profiles keep their IDs; unassigned historical classrooms
-- are deliberately not adopted merely because their account now has a child.
INSERT INTO study_learner_identities(id,user_id,created_at)
 SELECT id,user_id,created_at FROM study_learners;
CREATE FUNCTION studyc_learner_identity_guard() RETURNS trigger AS $$${LEARNER_IDENTITY_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER learner_identity_immutable BEFORE UPDATE ON study_learner_identities FOR EACH ROW EXECUTE FUNCTION studyc_learner_identity_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_learner_identities FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
ALTER TABLE study_learners ADD CONSTRAINT learner_profile_identity
 FOREIGN KEY(id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE;
ALTER TABLE study_classroom_sessions DROP CONSTRAINT study_classroom_sessions_learner_id_user_id_fkey;
ALTER TABLE study_classroom_sessions ADD CONSTRAINT classroom_learner_identity
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE;
ALTER TABLE study_classroom_sessions DROP CONSTRAINT study_classroom_sessions_check;
ALTER TABLE study_classroom_sessions ADD CONSTRAINT classroom_identity_card_presence
 CHECK(learner_card_version IS NULL OR learner_id IS NOT NULL);
CREATE TRIGGER classroom_learner_required BEFORE INSERT ON study_classroom_sessions FOR EACH ROW EXECUTE FUNCTION studyc_learner_identity_guard();
`;
