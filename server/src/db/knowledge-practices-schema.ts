import { ADAPTIVE_LESSON_GUARD } from "./lesson-preparations-schema.js";
export const KNOWLEDGE_PRACTICE_TABLES = ["study_knowledge_practices", "study_knowledge_practice_commands"] as const;
export const LEGACY_ADAPTIVE_MAINLINE = "CHECK (jsonb_typeof(mainline) = 'array'::text AND jsonb_array_length(mainline) >= 1 AND jsonb_array_length(mainline) <= 16 AND (path_version = 1 AND purpose = 'formal'::text AND preparation_id IS NULL AND jsonb_array_length(mainline) = 7 OR path_version = 2 AND preparation_id IS NOT NULL) AND (purpose <> 'diagnostic'::text OR mainline = '[\"D01\", \"D03\"]'::jsonb))";
export const KNOWLEDGE_PRACTICE_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='study_knowledge_practices' THEN
   IF to_jsonb(NEW)-ARRAY['session_id'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['session_id'] OR OLD.session_id IS NOT NULL OR NEW.session_id IS NULL THEN
    RAISE EXCEPTION 'Practice recommendation and started history are immutable' USING ERRCODE='23514';
   END IF;
  ELSIF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Practice command is immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_knowledge_practices' THEN
  IF NOT EXISTS(SELECT 1 FROM study_courses c WHERE c.id=NEW.course_id AND c.user_id=NEW.user_id AND c.study_set_id=NEW.study_set_id AND c.learner_id=NEW.learner_id AND c.status='confirmed' AND c.purpose='formal') THEN
   RAISE EXCEPTION 'Practice requires an owned confirmed source course' USING ERRCODE='23514';
  END IF;
  IF NEW.session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_lesson_sessions s WHERE s.id=NEW.session_id AND s.user_id=NEW.user_id AND s.study_set_id=NEW.study_set_id AND s.learner_id=NEW.learner_id AND s.practice_id=NEW.id AND s.path_version=3) THEN
   RAISE EXCEPTION 'Practice session ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;
export const KNOWLEDGE_PRACTICE_LESSON_GUARD = ADAPTIVE_LESSON_GUARD
 .replace('BEGIN\n',`BEGIN
 IF TG_OP='INSERT' AND TG_TABLE_NAME='study_lesson_sessions' THEN
  IF NEW.path_version=3 THEN
   IF NOT EXISTS(SELECT 1 FROM study_knowledge_practices p WHERE p.id=NEW.practice_id AND p.user_id=NEW.user_id AND p.study_set_id=NEW.study_set_id AND p.learner_id=NEW.learner_id AND p.course_id=NEW.course_id AND p.session_id IS NULL AND p.candidate->'questionIds'=NEW.mainline) THEN
    RAISE EXCEPTION 'Practice lesson requires an owned frozen recommendation' USING ERRCODE='23514';
   END IF;
  ELSIF NEW.practice_id IS NOT NULL THEN RAISE EXCEPTION 'Only practice lessons carry a practice identity' USING ERRCODE='23514';
  END IF;
 END IF;
`)
 .replace('c.preparation_id IS NOT DISTINCT FROM NEW.preparation_id', '(NEW.path_version=3 OR c.preparation_id IS NOT DISTINCT FROM NEW.preparation_id)');

export const KNOWLEDGE_PRACTICE_SQL = `
CREATE TABLE study_knowledge_practices(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,learner_id uuid NOT NULL,course_id uuid NOT NULL,
 source_session_id uuid,source text NOT NULL CHECK(source IN('agent','learning_state')),source_key text NOT NULL CHECK(char_length(source_key) BETWEEN 1 AND 200),
 source_digest text NOT NULL CHECK(source_digest~'^[a-f0-9]{64}$'),
 guidance jsonb NOT NULL CHECK(jsonb_typeof(guidance)='object'),guidance_sha256 text NOT NULL CHECK(guidance_sha256~'^[a-f0-9]{64}$'),
 candidate jsonb NOT NULL CHECK(jsonb_typeof(candidate)='object'),candidate_sha256 text NOT NULL CHECK(candidate_sha256~'^[a-f0-9]{64}$'),
 session_id uuid UNIQUE,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(source_session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 UNIQUE(user_id,source_key),UNIQUE(id,user_id,study_set_id,learner_id)
);
CREATE TABLE study_knowledge_practice_commands(
 user_id uuid NOT NULL,client_request_id uuid NOT NULL,practice_id uuid NOT NULL,study_set_id uuid NOT NULL,learner_id uuid NOT NULL,
 request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,client_request_id),
 FOREIGN KEY(practice_id,user_id,study_set_id,learner_id) REFERENCES study_knowledge_practices(id,user_id,study_set_id,learner_id) ON DELETE CASCADE
);
ALTER TABLE study_lesson_sessions ADD COLUMN practice_id uuid;
ALTER TABLE study_lesson_sessions ADD FOREIGN KEY(practice_id,user_id,study_set_id,learner_id) REFERENCES study_knowledge_practices(id,user_id,study_set_id,learner_id) ON DELETE CASCADE;
ALTER TABLE study_lesson_sessions DROP CONSTRAINT study_lesson_sessions_path_version_check;
ALTER TABLE study_lesson_sessions ADD CONSTRAINT study_lesson_sessions_path_version_check CHECK(path_version IN(1,2,3));
ALTER TABLE study_lesson_sessions DROP CONSTRAINT adaptive_mainline;
ALTER TABLE study_lesson_sessions ADD CONSTRAINT adaptive_mainline CHECK(
 (${LEGACY_ADAPTIVE_MAINLINE.slice(7,-1)} AND practice_id IS NULL) OR
 (path_version=3 AND purpose='formal' AND preparation_id IS NULL AND practice_id IS NOT NULL AND adaptation_snapshot IS NULL AND child_choice IS NULL
  AND jsonb_typeof(mainline)='array' AND jsonb_array_length(mainline) BETWEEN 1 AND 3
  AND mainline<@'["D01","D02","D03","D04","G01","G02","G03","G04","G05","G06","I01","I02","I03","I04","R01","R02"]'::jsonb)
);
DROP INDEX lesson_one_open_course;
CREATE UNIQUE INDEX lesson_one_open_course ON study_lesson_sessions(user_id,course_id) WHERE status IN('active','paused') AND path_version<>3;
CREATE UNIQUE INDEX lesson_one_open_practice ON study_lesson_sessions(user_id,learner_id) WHERE path_version=3 AND status IN('active','paused');
CREATE FUNCTION studyc_knowledge_practice_guard() RETURNS trigger AS $$${KNOWLEDGE_PRACTICE_GUARD}$$ LANGUAGE plpgsql;
${KNOWLEDGE_PRACTICE_TABLES.map(table=>`CREATE TRIGGER knowledge_practice_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_knowledge_practice_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join("\n")}
CREATE OR REPLACE FUNCTION studyc_lesson_guard() RETURNS trigger AS $$${KNOWLEDGE_PRACTICE_LESSON_GUARD}$$ LANGUAGE plpgsql;
`;
