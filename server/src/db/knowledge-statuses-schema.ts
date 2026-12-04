export const KNOWLEDGE_STATUS_TABLES = ["study_knowledge_statuses"] as const;
export const KNOWLEDGE_STATUS_GUARD = `
BEGIN
 IF TG_OP='INSERT' AND NEW.version<>1 THEN
  RAISE EXCEPTION 'Knowledge status starts at version one' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND (
  NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.knowledge_id IS DISTINCT FROM OLD.knowledge_id
  OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.version<>OLD.version+1
 ) THEN
  RAISE EXCEPTION 'Knowledge status identity and version are immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;`;
export const KNOWLEDGE_STATUS_SQL = `
CREATE TABLE study_knowledge_statuses(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 knowledge_id text NOT NULL CHECK(knowledge_id~'^[a-z][a-z0-9-]{1,119}$'),
 status text NOT NULL CHECK(status IN('needs_practice','unknown','mastered')),
 version integer NOT NULL CHECK(version>0),source text NOT NULL CHECK(source='parent'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,knowledge_id)
);
CREATE FUNCTION studyc_knowledge_status_guard() RETURNS trigger AS $$${KNOWLEDGE_STATUS_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER knowledge_status_identity BEFORE INSERT OR UPDATE ON study_knowledge_statuses FOR EACH ROW EXECUTE FUNCTION studyc_knowledge_status_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_knowledge_statuses FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
