export const PROFILE_TABLES = [
  "study_learning_profiles",
  "study_learning_profile_versions",
] as const;
export const PROFILE_IMMUTABLE = `BEGIN
 IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Learning profile history is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;`;
export const PROFILE_SQL = `
CREATE TABLE study_learning_profiles(
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 version integer NOT NULL CHECK(version>0),fields jsonb NOT NULL CHECK(jsonb_typeof(fields)='object'),
 source text NOT NULL CHECK(source='user'),confirmed boolean NOT NULL CHECK(confirmed),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE study_learning_profile_versions(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,version integer NOT NULL CHECK(version>0),
 fields jsonb NOT NULL CHECK(jsonb_typeof(fields)='object'),source text NOT NULL CHECK(source='user'),
 confirmed boolean NOT NULL CHECK(confirmed),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,version)
);
CREATE FUNCTION studyc_profile_history_immutable() RETURNS trigger AS $$${PROFILE_IMMUTABLE}$$ LANGUAGE plpgsql;
CREATE TRIGGER immutable_history BEFORE UPDATE ON study_learning_profile_versions FOR EACH ROW EXECUTE FUNCTION studyc_profile_history_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_learning_profiles FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_learning_profile_versions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
