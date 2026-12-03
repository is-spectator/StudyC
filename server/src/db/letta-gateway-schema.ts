export const LETTA_GATEWAY_TABLES = ["study_letta_gateway_grants"] as const;
export const LETTA_GATEWAY_GUARD = `
BEGIN
 IF TG_OP='UPDATE' AND (NEW.runtime_id,NEW.user_id,NEW.epoch,NEW.token_sha256,NEW.created_at)
 IS DISTINCT FROM (OLD.runtime_id,OLD.user_id,OLD.epoch,OLD.token_sha256,OLD.created_at) THEN
  RAISE EXCEPTION 'Gateway grant identity is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.submission_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_letta_submissions s WHERE s.id=NEW.submission_id AND s.runtime_id=NEW.runtime_id AND s.user_id=NEW.user_id AND s.epoch=NEW.epoch) THEN
  RAISE EXCEPTION 'Gateway submission owner mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;`;
export const LETTA_GATEWAY_SQL = `
CREATE TABLE study_letta_gateway_grants(
 runtime_id uuid PRIMARY KEY,user_id uuid NOT NULL,epoch integer NOT NULL,token_sha256 text NOT NULL UNIQUE CHECK(token_sha256 ~ '^[a-f0-9]{64}$'),
 submission_id uuid,status text NOT NULL CHECK(status IN('catalog','active','revoked')),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(runtime_id,user_id,epoch) REFERENCES study_letta_runtimes(id,user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(submission_id,user_id) REFERENCES study_letta_submissions(id,user_id) ON DELETE CASCADE,
 CHECK(status<>'active' OR submission_id IS NOT NULL)
);
CREATE FUNCTION studyc_letta_gateway_guard() RETURNS trigger AS $$${LETTA_GATEWAY_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_letta_gateway_grants FOR EACH ROW EXECUTE FUNCTION studyc_letta_gateway_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_letta_gateway_grants FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
