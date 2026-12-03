import {COURSE_GUARD} from './courses-schema.js';
import {LESSON_GUARD} from './lesson-sessions-schema.js';

export const PREPARATION_TABLES=['study_lesson_preparations','study_preparation_commands','study_adaptive_course_plans'] as const;
export const ADAPTIVE_COURSE_GUARD=COURSE_GUARD.replace('BEGIN\n',`BEGIN
 IF TG_TABLE_NAME='study_courses' THEN
  IF NEW.purpose='diagnostic' AND (NEW.status<>'draft' OR NEW.preparation_id IS NULL) THEN RAISE EXCEPTION 'Diagnostic course cannot be parent-confirmed' USING ERRCODE='23514'; END IF;
  IF NEW.preparation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_lesson_preparations p WHERE p.id=NEW.preparation_id AND p.user_id=NEW.user_id AND p.study_set_id=NEW.study_set_id AND p.learner_id=NEW.learner_id AND p.learner_card_version=NEW.learner_card_version) THEN RAISE EXCEPTION 'Prepared course ownership mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='study_course_commands' THEN
  IF EXISTS(SELECT 1 FROM study_courses c WHERE c.id=NEW.course_id AND c.purpose='diagnostic') THEN RAISE EXCEPTION 'Diagnostic course is private to preparation' USING ERRCODE='23514'; END IF;
 END IF;
`);
export const ADAPTIVE_LESSON_GUARD=LESSON_GUARD.replaceAll("ARRAY['version','status','step_index','draft','updated_at','completed_at']","ARRAY['version','status','step_index','draft','updated_at','completed_at','adult_availability']")
 .replace('BEGIN\n',`BEGIN
 IF TG_OP='INSERT' AND TG_TABLE_NAME='study_lesson_sessions' THEN
  IF (SELECT count(*)<>count(DISTINCT value) FROM jsonb_array_elements_text(NEW.mainline)) OR NOT (NEW.pack_snapshot ?& ARRAY(SELECT jsonb_array_elements_text(NEW.mainline))) THEN RAISE EXCEPTION 'Lesson path contains unreviewed or repeated tasks' USING ERRCODE='23514'; END IF;
  IF NEW.path_version=2 AND NEW.purpose='formal' THEN
   IF NEW.adaptation_snapshot IS NULL OR NEW.adaptation_snapshot->'selectedSteps' IS DISTINCT FROM NEW.mainline OR NEW.content_snapshot->'adaptivePlan' IS DISTINCT FROM NEW.adaptation_snapshot THEN RAISE EXCEPTION 'Adaptive lesson path snapshot mismatch' USING ERRCODE='23514'; END IF;
   IF NOT EXISTS(SELECT 1 FROM study_lesson_preparations p WHERE p.id=NEW.preparation_id AND p.user_id=NEW.user_id AND p.study_set_id=NEW.study_set_id AND p.status='built' AND p.formal_course_id=NEW.course_id) THEN RAISE EXCEPTION 'Formal lesson requires a built preparation' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.purpose='diagnostic' AND (NEW.adaptation_snapshot IS NOT NULL OR NEW.child_choice IS NOT NULL) THEN RAISE EXCEPTION 'Diagnostic cannot masquerade as an adaptive formal lesson' USING ERRCODE='23514'; END IF;
 END IF;
`)
 .replace("AND c.status='confirmed'",`AND c.preparation_id IS NOT DISTINCT FROM NEW.preparation_id AND
    ((NEW.purpose='formal' AND c.purpose='formal' AND c.status='confirmed') OR
     (NEW.purpose='diagnostic' AND c.purpose='diagnostic' AND c.status='draft' AND NEW.preparation_id IS NOT NULL))`);
export const PREPARATION_GUARD=`
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='study_lesson_preparations' THEN
   IF to_jsonb(NEW)-ARRAY['version','status','diagnostic_course_id','diagnostic_session_id','formal_course_id','adaptive_plan','adaptive_plan_sha256','updated_at'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['version','status','diagnostic_course_id','diagnostic_session_id','formal_course_id','adaptive_plan','adaptive_plan_sha256','updated_at']
    OR NEW.version<>OLD.version+1 OR OLD.status='built'
    OR (OLD.diagnostic_session_id IS NOT NULL AND (NEW.diagnostic_session_id,NEW.diagnostic_course_id) IS DISTINCT FROM (OLD.diagnostic_session_id,OLD.diagnostic_course_id))
    OR NOT((OLD.status='prepared' AND NEW.status IN('diagnosing','built')) OR (OLD.status='diagnosing' AND NEW.status='built')) THEN
    RAISE EXCEPTION 'Preparation settings, snapshots and completed history are immutable' USING ERRCODE='23514';
   END IF;
  ELSIF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Preparation command and adaptive plan are immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_lesson_preparations' THEN
  IF NEW.diagnostic_course_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_courses c JOIN study_lesson_sessions s ON s.course_id=c.id WHERE c.id=NEW.diagnostic_course_id AND s.id=NEW.diagnostic_session_id AND c.user_id=NEW.user_id AND c.study_set_id=NEW.study_set_id AND c.preparation_id=NEW.id AND c.purpose='diagnostic' AND c.status='draft' AND s.purpose='diagnostic' AND s.preparation_id=NEW.id) THEN RAISE EXCEPTION 'Preparation diagnostic ownership mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.formal_course_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_courses c WHERE c.id=NEW.formal_course_id AND c.user_id=NEW.user_id AND c.study_set_id=NEW.study_set_id AND c.preparation_id=NEW.id AND c.purpose='formal' AND c.learner_id=NEW.learner_id AND c.learner_card_version=NEW.learner_card_version) THEN RAISE EXCEPTION 'Preparation formal course ownership mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='study_adaptive_course_plans' THEN
  IF NOT EXISTS(SELECT 1 FROM study_courses c JOIN study_lesson_preparations p ON p.id=NEW.preparation_id WHERE c.id=NEW.course_id AND c.user_id=NEW.user_id AND c.study_set_id=NEW.study_set_id AND c.preparation_id=p.id AND c.purpose='formal' AND p.formal_course_id=c.id AND p.adaptive_plan=NEW.plan_snapshot AND p.adaptive_plan_sha256=NEW.plan_sha256) THEN RAISE EXCEPTION 'Adaptive course plan ownership mismatch' USING ERRCODE='23514'; END IF;
  IF (SELECT count(*)<>count(DISTINCT value) FROM jsonb_array_elements_text(NEW.mainline)) THEN RAISE EXCEPTION 'Adaptive mainline repeats a task' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;`;
export const PREPARATION_SQL=`
CREATE TABLE study_lesson_preparations(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,learner_id uuid NOT NULL,learner_card_version integer NOT NULL CHECK(learner_card_version>0),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),status text NOT NULL DEFAULT 'prepared' CHECK(status IN('prepared','diagnosing','built')),
 settings jsonb NOT NULL CHECK(jsonb_typeof(settings)='object'),learner_snapshot jsonb NOT NULL CHECK(jsonb_typeof(learner_snapshot)='object'),learner_snapshot_sha256 text NOT NULL CHECK(learner_snapshot_sha256~'^[a-f0-9]{64}$'),
 diagnostic_course_id uuid,diagnostic_session_id uuid,formal_course_id uuid,adaptive_plan jsonb,adaptive_plan_sha256 text CHECK(adaptive_plan_sha256~'^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((diagnostic_course_id IS NULL)=(diagnostic_session_id IS NULL)),
 CHECK((status='prepared' AND diagnostic_session_id IS NULL AND formal_course_id IS NULL AND adaptive_plan IS NULL AND adaptive_plan_sha256 IS NULL) OR (status='diagnosing' AND diagnostic_session_id IS NOT NULL AND formal_course_id IS NULL AND adaptive_plan IS NULL AND adaptive_plan_sha256 IS NULL) OR (status='built' AND formal_course_id IS NOT NULL AND adaptive_plan IS NOT NULL AND adaptive_plan_sha256 IS NOT NULL)),
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,learner_card_version) REFERENCES study_learner_card_versions(learner_id,version) ON DELETE CASCADE,
 FOREIGN KEY(diagnostic_course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(formal_course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(diagnostic_session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 UNIQUE(id,user_id,study_set_id)
);
ALTER TABLE study_courses ADD COLUMN purpose text NOT NULL DEFAULT 'formal' CHECK(purpose IN('formal','diagnostic'));
ALTER TABLE study_courses ADD COLUMN preparation_id uuid;
ALTER TABLE study_courses ADD FOREIGN KEY(preparation_id,user_id,study_set_id) REFERENCES study_lesson_preparations(id,user_id,study_set_id) ON DELETE CASCADE;
CREATE TABLE study_preparation_commands(
 user_id uuid NOT NULL,client_request_id uuid NOT NULL,study_set_id uuid NOT NULL,preparation_id uuid NOT NULL,action text NOT NULL CHECK(action IN('create','diagnostic','build')),request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,client_request_id),FOREIGN KEY(preparation_id,user_id,study_set_id) REFERENCES study_lesson_preparations(id,user_id,study_set_id) ON DELETE CASCADE
);
CREATE TABLE study_adaptive_course_plans(
 course_id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,preparation_id uuid NOT NULL UNIQUE,
 plan_snapshot jsonb NOT NULL CHECK(jsonb_typeof(plan_snapshot)='object'),plan_sha256 text NOT NULL CHECK(plan_sha256~'^[a-f0-9]{64}$'),
 mainline jsonb NOT NULL CHECK(jsonb_typeof(mainline)='array' AND jsonb_array_length(mainline) BETWEEN 1 AND 16 AND mainline<@'["D01","D02","D03","D04","G01","G02","G03","G04","G05","G06","I01","I02","I03","I04","R01","R02"]'::jsonb),
 pack_snapshot jsonb NOT NULL CHECK(jsonb_typeof(pack_snapshot)='object'),pack_sha256 text NOT NULL CHECK(pack_sha256~'^[a-f0-9]{64}$'),context_question_id text NOT NULL CHECK(context_question_id IN('I01','I02')),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(preparation_id,user_id,study_set_id) REFERENCES study_lesson_preparations(id,user_id,study_set_id) ON DELETE CASCADE
);
ALTER TABLE study_lesson_sessions ADD COLUMN purpose text NOT NULL DEFAULT 'formal' CHECK(purpose IN('formal','diagnostic'));
ALTER TABLE study_lesson_sessions ADD COLUMN preparation_id uuid;
ALTER TABLE study_lesson_sessions ADD COLUMN path_version integer NOT NULL DEFAULT 1 CHECK(path_version IN(1,2));
ALTER TABLE study_lesson_sessions ADD COLUMN adaptation_snapshot jsonb CHECK(adaptation_snapshot IS NULL OR jsonb_typeof(adaptation_snapshot)='object');
ALTER TABLE study_lesson_sessions ADD COLUMN adaptation_sha256 text CHECK(adaptation_sha256~'^[a-f0-9]{64}$');
ALTER TABLE study_lesson_sessions ADD COLUMN child_choice jsonb CHECK(child_choice IS NULL OR jsonb_typeof(child_choice)='object');
ALTER TABLE study_lesson_sessions ADD COLUMN adult_availability text CHECK(adult_availability IN('present','start_only','none'));
ALTER TABLE study_lesson_sessions ADD CONSTRAINT adaptation_hash_pair CHECK((adaptation_snapshot IS NULL)=(adaptation_sha256 IS NULL));
ALTER TABLE study_lesson_sessions ADD FOREIGN KEY(preparation_id,user_id,study_set_id) REFERENCES study_lesson_preparations(id,user_id,study_set_id) ON DELETE CASCADE;
ALTER TABLE study_lesson_sessions DROP CONSTRAINT study_lesson_sessions_mainline_check;
ALTER TABLE study_lesson_sessions DROP CONSTRAINT study_lesson_sessions_step_index_check;
ALTER TABLE study_lesson_sessions DROP CONSTRAINT study_lesson_sessions_check;
ALTER TABLE study_lesson_sessions ADD CONSTRAINT adaptive_mainline CHECK(jsonb_typeof(mainline)='array' AND jsonb_array_length(mainline) BETWEEN 1 AND 16 AND ((path_version=1 AND purpose='formal' AND preparation_id IS NULL AND jsonb_array_length(mainline)=7) OR (path_version=2 AND preparation_id IS NOT NULL)) AND (purpose<>'diagnostic' OR mainline='["D01","D03"]'::jsonb));
ALTER TABLE study_lesson_sessions ADD CONSTRAINT adaptive_step_index CHECK(step_index BETWEEN 0 AND 16);
ALTER TABLE study_lesson_sessions ADD CONSTRAINT adaptive_completion CHECK((status='completed' AND step_index=jsonb_array_length(mainline) AND completed_at IS NOT NULL) OR (status<>'completed' AND step_index<jsonb_array_length(mainline) AND completed_at IS NULL));
ALTER TABLE study_lesson_commands DROP CONSTRAINT study_lesson_commands_action_check;
ALTER TABLE study_lesson_commands ADD CONSTRAINT study_lesson_commands_action_check CHECK(action IN('start','submit','next','skip','pause','resume','request_help','ack_help','clarify_concept'));
ALTER TABLE study_lesson_agent_turns DROP CONSTRAINT study_lesson_agent_turns_step_index_check;
ALTER TABLE study_lesson_agent_turns ADD CONSTRAINT study_lesson_agent_turns_step_index_check CHECK(step_index BETWEEN 0 AND 15);
CREATE OR REPLACE FUNCTION studyc_course_guard() RETURNS trigger AS $$${ADAPTIVE_COURSE_GUARD}$$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION studyc_lesson_guard() RETURNS trigger AS $$${ADAPTIVE_LESSON_GUARD}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_preparation_guard() RETURNS trigger AS $$${PREPARATION_GUARD}$$ LANGUAGE plpgsql;
${PREPARATION_TABLES.map(t=>`CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION studyc_preparation_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join('\n')}
`;
