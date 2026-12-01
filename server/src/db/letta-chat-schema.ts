export const LETTA_CHAT_TABLES = ["study_letta_chat_adoptions"] as const;
export const LETTA_CHAT_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Chat adoption is immutable' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM study_chat_threads t WHERE t.id=NEW.thread_id AND t.user_id=NEW.user_id AND t.study_set_id=NEW.study_set_id) THEN
  RAISE EXCEPTION 'Chat adoption ownership mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;`;
export const LETTA_CHAT_SQL = `
CREATE TABLE study_letta_chat_adoptions(
 thread_id uuid NOT NULL,user_id uuid NOT NULL,study_set_id uuid NOT NULL,epoch integer NOT NULL,
 migration_version integer NOT NULL CHECK(migration_version=1),mode text NOT NULL CHECK(mode='clean_start'),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(thread_id,epoch),
 FOREIGN KEY(thread_id,user_id) REFERENCES study_chat_threads(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE
);
CREATE FUNCTION studyc_letta_chat_guard() RETURNS trigger AS $$${LETTA_CHAT_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_letta_chat_adoptions FOR EACH ROW EXECUTE FUNCTION studyc_letta_chat_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_letta_chat_adoptions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
