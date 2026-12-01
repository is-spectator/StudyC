export const MATERIAL_INDEX_TABLES = [
  "study_material_indexes",
  "study_material_chunks",
] as const;
export const MATERIAL_INDEX_QUEUE = `
BEGIN
 INSERT INTO study_material_indexes(material_id,version,user_id,study_set_id) VALUES(NEW.material_id,NEW.version,NEW.user_id,NEW.study_set_id);
 RETURN NEW;
END;`;
export const MATERIAL_INDEX_GUARD = `
DECLARE item record;
BEGIN
 IF TG_TABLE_NAME='study_material_indexes' THEN
  IF TG_OP='UPDATE' AND (NEW.material_id,NEW.version,NEW.user_id,NEW.study_set_id,NEW.index_version,NEW.created_at) IS DISTINCT FROM (OLD.material_id,OLD.version,OLD.user_id,OLD.study_set_id,OLD.index_version,OLD.created_at) THEN RAISE EXCEPTION 'Material index identity is immutable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM study_material_versions v WHERE v.material_id=NEW.material_id AND v.version=NEW.version AND v.user_id=NEW.user_id AND v.study_set_id=NEW.study_set_id) THEN RAISE EXCEPTION 'Material index owner mismatch' USING ERRCODE='23514'; END IF;
 ELSE
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Material chunks are immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO item FROM study_material_indexes i WHERE i.material_id=NEW.material_id AND i.version=NEW.version AND i.user_id=NEW.user_id AND i.study_set_id=NEW.study_set_id;
  IF NOT FOUND OR item.status<>'building' OR NEW.char_end>item.body_utf16_length THEN RAISE EXCEPTION 'Chunk index context mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;`;
export const MATERIAL_INDEX_SQL = `
CREATE TABLE study_material_indexes(
 material_id uuid NOT NULL,version integer NOT NULL,user_id uuid NOT NULL,study_set_id uuid NOT NULL,
 index_version text NOT NULL DEFAULT 'utf16-literal-chunks-v1' CHECK(index_version='utf16-literal-chunks-v1'),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN('queued','building','ready','failed')),
 body_sha256 text CHECK(body_sha256~'^[a-f0-9]{64}$'),body_utf16_length integer CHECK(body_utf16_length BETWEEN 0 AND 1048576),
 metadata_sha256 text CHECK(metadata_sha256~'^[a-f0-9]{64}$'),chunk_set_sha256 text CHECK(chunk_set_sha256~'^[a-f0-9]{64}$'),
 chunk_count integer NOT NULL DEFAULT 0 CHECK(chunk_count BETWEEN 0 AND 4096),
 structural_warnings jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(structural_warnings)='object'),
 error_code text CHECK(error_code~'^[a-z_]{1,80}$'),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(material_id,version),UNIQUE(material_id,version,user_id,study_set_id),
 FOREIGN KEY(material_id,version) REFERENCES study_material_versions(material_id,version) ON DELETE CASCADE,
 CHECK(status<>'ready' OR body_sha256 IS NOT NULL AND metadata_sha256 IS NOT NULL AND chunk_set_sha256 IS NOT NULL AND body_utf16_length>0 AND chunk_count>0)
);
CREATE INDEX study_material_indexes_pending ON study_material_indexes(status,created_at,material_id,version);
CREATE TABLE study_material_chunks(
 material_id uuid NOT NULL,version integer NOT NULL,user_id uuid NOT NULL,study_set_id uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 4095),
 chunk_key text NOT NULL CHECK(chunk_key~'^[a-f0-9]{64}$'),char_start integer NOT NULL CHECK(char_start>=0),char_end integer NOT NULL CHECK(char_end>char_start),
 text text NOT NULL CHECK(octet_length(text) BETWEEN 1 AND 8192),text_sha256 text NOT NULL CHECK(text_sha256~'^[a-f0-9]{64}$'),
 page_number integer CHECK(page_number BETWEEN 1 AND 30),heading text CHECK(char_length(heading)<=160),
 PRIMARY KEY(material_id,version,ordinal),UNIQUE(material_id,version,chunk_key),
 FOREIGN KEY(material_id,version,user_id,study_set_id) REFERENCES study_material_indexes(material_id,version,user_id,study_set_id) ON DELETE CASCADE
);
CREATE FUNCTION studyc_material_index_guard() RETURNS trigger AS $$${MATERIAL_INDEX_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_material_indexes FOR EACH ROW EXECUTE FUNCTION studyc_material_index_guard();
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_material_chunks FOR EACH ROW EXECUTE FUNCTION studyc_material_index_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_material_indexes FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_material_chunks FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE FUNCTION studyc_queue_material_index() RETURNS trigger AS $$${MATERIAL_INDEX_QUEUE}$$ LANGUAGE plpgsql;
CREATE TRIGGER studyc_material_index_queue AFTER INSERT ON study_material_versions FOR EACH ROW EXECUTE FUNCTION studyc_queue_material_index();
INSERT INTO study_material_indexes(material_id,version,user_id,study_set_id) SELECT v.material_id,v.version,v.user_id,v.study_set_id FROM study_material_versions v JOIN users u ON u.id=v.user_id WHERE u.deleted_at IS NULL;
`;
