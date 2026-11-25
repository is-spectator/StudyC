export const EXPERIENCE_TABLES = ['study_experiences', 'study_material_versions', 'study_material_restore_requests'] as const;
export const MATERIAL_VERSION_TRIGGER = 'studyc_material_version_capture';
/** Include this body in migration 16's function fingerprint. */
export const MATERIAL_VERSION_CAPTURE_BODY = `
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.study_set_id IS DISTINCT FROM OLD.study_set_id THEN
      RAISE EXCEPTION 'Material history ownership is immutable' USING ERRCODE = '23514';
    END IF;
    IF NEW.version = OLD.version AND NEW.title = OLD.title AND NEW.body = OLD.body THEN RETURN NEW; END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'Material changes must create the next version' USING ERRCODE = '23514';
    END IF;
  END IF;
  INSERT INTO study_material_versions(material_id,user_id,study_set_id,version,title,body,recorded_at,is_baseline)
    VALUES(NEW.id,NEW.user_id,NEW.study_set_id,NEW.version,NEW.title,NEW.body,NEW.updated_at,false);
  RETURN NEW;
END;
`;
export const MATERIAL_VERSION_IMMUTABLE_BODY = `
BEGIN
  RAISE EXCEPTION 'Material version snapshots are immutable' USING ERRCODE = '23514';
END;
`;
export const EXPERIENCE_SQL = `
CREATE TABLE study_experiences (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 study_set_id uuid,kind text NOT NULL CHECK(kind IN ('highlight','reading','audio','video','assignment','recording','tutor','plugin','game','app','profile')),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160 AND title=btrim(title)),
 data jsonb NOT NULL CHECK(jsonb_typeof(data)='object' AND octet_length(data::text)<=262144),
 source_snapshots jsonb NOT NULL CHECK(jsonb_typeof(source_snapshots)='array' AND jsonb_array_length(source_snapshots)<=5 AND octet_length(source_snapshots::text)<=1572864),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),client_request_id uuid NOT NULL,creation_digest text NOT NULL CHECK(creation_digest~'^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),archived_at timestamptz,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,UNIQUE(user_id,client_request_id)
);
CREATE INDEX study_experiences_owner_kind_created ON study_experiences(user_id,kind,created_at DESC,id DESC);
CREATE INDEX study_experiences_owner_set_created ON study_experiences(user_id,study_set_id,created_at DESC,id DESC);
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_experiences FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TABLE study_material_versions (
 material_id uuid NOT NULL REFERENCES study_materials(id) ON DELETE CASCADE,user_id uuid NOT NULL,
 study_set_id uuid NOT NULL,version integer NOT NULL CHECK(version>0),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 120),body text NOT NULL CHECK(octet_length(body)<=1048576),
 recorded_at timestamptz NOT NULL,is_baseline boolean NOT NULL,
 PRIMARY KEY(material_id,version),FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE
);
CREATE INDEX study_material_versions_owner_set ON study_material_versions(user_id,study_set_id,material_id,version DESC);
INSERT INTO study_material_versions(material_id,user_id,study_set_id,version,title,body,recorded_at,is_baseline)
 SELECT id,user_id,study_set_id,version,title,body,updated_at,true FROM study_materials;
CREATE FUNCTION studyc_capture_material_version() RETURNS trigger AS $$${MATERIAL_VERSION_CAPTURE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER ${MATERIAL_VERSION_TRIGGER} AFTER INSERT OR UPDATE ON study_materials FOR EACH ROW EXECUTE FUNCTION studyc_capture_material_version();
CREATE FUNCTION studyc_material_version_immutable() RETURNS trigger AS $$${MATERIAL_VERSION_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER material_version_immutable BEFORE UPDATE ON study_material_versions FOR EACH ROW EXECUTE FUNCTION studyc_material_version_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_material_versions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TABLE study_material_restore_requests (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,client_request_id uuid NOT NULL,
 material_id uuid NOT NULL,restored_version integer NOT NULL,creation_digest text NOT NULL CHECK(creation_digest~'^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,client_request_id),
 FOREIGN KEY(material_id,restored_version) REFERENCES study_material_versions(material_id,version) ON DELETE CASCADE
);
CREATE TRIGGER active_user_write BEFORE INSERT ON study_material_restore_requests FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
