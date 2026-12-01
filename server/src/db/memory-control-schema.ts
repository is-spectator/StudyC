export const MEMORY_CONTROL_TABLES = ["study_memory_resets"] as const;
export const MEMORY_CONTROL_GUARD = `
BEGIN
 IF TG_OP='UPDATE' AND (to_jsonb(NEW)-ARRAY['status','updated_at','error_code','lease_token','lease_expires_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','updated_at','error_code','lease_token','lease_expires_at']) THEN
  RAISE EXCEPTION 'Memory reset identity is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;`;
export const MEMORY_CONTROL_SQL = `
CREATE TABLE study_memory_resets(
 id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 from_epoch integer NOT NULL CHECK(from_epoch>0),to_epoch integer NOT NULL CHECK(to_epoch=from_epoch+1),
 status text NOT NULL DEFAULT 'processing' CHECK(status IN('processing','completed')),
 lease_token uuid,lease_expires_at timestamptz,CHECK((lease_token IS NULL)=(lease_expires_at IS NULL)),
 error_code text CHECK(error_code ~ '^[a-z_]{1,80}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,to_epoch)
);
CREATE FUNCTION studyc_memory_reset_guard() RETURNS trigger AS $$${MEMORY_CONTROL_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_memory_resets FOR EACH ROW EXECUTE FUNCTION studyc_memory_reset_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_memory_resets FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
