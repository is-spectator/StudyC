export const COURSE_TABLES = ["study_courses", "study_course_versions", "study_course_commands"] as const;
export const COURSE_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='study_courses' THEN
   IF to_jsonb(NEW)-ARRAY['status','confirmed_at'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['status','confirmed_at']
    OR OLD.status<>'draft' OR NEW.status<>'confirmed' OR OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Course content and confirmation are immutable' USING ERRCODE='23514';
   END IF;
  ELSIF NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'Course version and command history are immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='INSERT' AND TG_TABLE_NAME='study_course_versions' THEN
  IF NOT EXISTS(SELECT 1 FROM study_courses c WHERE c.id=NEW.course_id AND c.user_id=NEW.user_id
   AND c.study_set_id=NEW.study_set_id AND c.version=NEW.version
   AND c.template_id=NEW.content_snapshot->>'templateId' AND c.source_kind=NEW.content_snapshot->>'sourceKind') THEN
   RAISE EXCEPTION 'Course snapshot ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='INSERT' AND TG_TABLE_NAME='study_course_commands' THEN
  IF NOT EXISTS(SELECT 1 FROM study_courses c WHERE c.id=NEW.course_id AND c.user_id=NEW.user_id
   AND c.study_set_id=NEW.study_set_id AND (NEW.action='create' OR c.status='confirmed')) THEN
   RAISE EXCEPTION 'Course command ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;
export const COURSE_SQL = `
CREATE TABLE study_courses(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 study_set_id uuid NOT NULL,learner_id uuid NOT NULL,learner_card_version integer NOT NULL CHECK(learner_card_version>0),
 version integer NOT NULL CHECK(version=1),title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160),
 template_id text NOT NULL CHECK(template_id='segment-counting-v1'),source_kind text NOT NULL CHECK(source_kind='reviewed_template'),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN('draft','confirmed')),
 created_at timestamptz NOT NULL DEFAULT now(),confirmed_at timestamptz,
 CHECK((status='draft' AND confirmed_at IS NULL) OR (status='confirmed' AND confirmed_at IS NOT NULL)),
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,learner_card_version) REFERENCES study_learner_card_versions(learner_id,version) ON DELETE CASCADE,
 UNIQUE(id,user_id,study_set_id)
);
CREATE INDEX courses_owner_set_created ON study_courses(user_id,study_set_id,created_at DESC,id DESC);
CREATE TABLE study_course_versions(
 course_id uuid NOT NULL,user_id uuid NOT NULL,study_set_id uuid NOT NULL,
 version integer NOT NULL CHECK(version>0),content_snapshot jsonb NOT NULL CHECK(jsonb_typeof(content_snapshot)='object'),
 content_sha256 text NOT NULL CHECK(content_sha256~'^[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(course_id,version),
 FOREIGN KEY(course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE
);
ALTER TABLE study_courses ADD CONSTRAINT study_course_current_version FOREIGN KEY(id,version)
 REFERENCES study_course_versions(course_id,version) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE study_course_commands(
 user_id uuid NOT NULL,client_request_id uuid NOT NULL,study_set_id uuid NOT NULL,course_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN('create','confirm')),request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,client_request_id),
 FOREIGN KEY(course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE
);
CREATE FUNCTION studyc_course_guard() RETURNS trigger AS $$${COURSE_GUARD}$$ LANGUAGE plpgsql;
${COURSE_TABLES.map((table) => `CREATE TRIGGER course_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_course_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join("\n")}
`;
