import { LETTA_GUARD } from './letta-schema.js';

export const TEACHING_TABLES = ['study_teaching_agent_bindings','study_teaching_conversations','study_lesson_agent_turns'] as const;
export const TEACHING_SUBMISSION_OWNER = `
 IF NOT EXISTS(
  SELECT 1 FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id
  JOIN study_lesson_agent_turns t ON t.job_id=j.id JOIN study_teaching_conversations c ON c.id=NEW.teaching_conversation_id
  WHERE a.id=NEW.attempt_id AND j.id=NEW.job_id AND a.user_id=NEW.user_id AND j.user_id=NEW.user_id
  AND j.kind='lesson_turn' AND j.study_set_id=NEW.study_set_id AND t.user_id=NEW.user_id AND t.epoch=NEW.epoch
  AND c.user_id=t.user_id AND c.epoch=t.epoch AND c.runtime_id=NEW.runtime_id AND c.study_set_id=t.study_set_id
  AND c.agent_binding_id=t.agent_binding_id AND c.lesson_session_id=t.session_id AND t.context_sha256=NEW.teaching_context_sha256) THEN
  RAISE EXCEPTION 'Teaching submission ownership mismatch' USING ERRCODE='23514';
 END IF;`;
// v25 remains byte-for-byte historical. v35 owns this explicit role branch.
const oldSubmissionStart=LETTA_GUARD.indexOf(" IF TG_TABLE_NAME='study_letta_submissions' THEN\n");
const oldSubmissionEnd=LETTA_GUARD.indexOf(" IF TG_OP='INSERT'",oldSubmissionStart);
if(oldSubmissionStart<0||oldSubmissionEnd<=oldSubmissionStart)throw new Error('Historical Letta submission guard boundary changed');
const oldSubmissionGuard=LETTA_GUARD.slice(oldSubmissionStart,oldSubmissionEnd);
export const TEACHING_LETTA_GUARD = LETTA_GUARD.replace(
  oldSubmissionGuard,
  ` IF TG_TABLE_NAME='study_letta_submissions' THEN\n IF NEW.execution_kind='qa' THEN\n IF EXISTS(SELECT 1 FROM study_generation_jobs j WHERE j.id=NEW.job_id AND j.kind='lesson_turn') THEN RAISE EXCEPTION 'Teaching requires its own role mapping' USING ERRCODE='23514'; END IF;\n${oldSubmissionGuard}\n ELSE\n${TEACHING_SUBMISSION_OWNER}\n END IF;\n END IF;\n`,
).replace(" IF TG_TABLE_NAME='study_letta_conversations' THEN", `
 IF TG_TABLE_NAME='study_letta_runtimes' THEN
  IF NEW.external_agent_id IS NOT NULL AND EXISTS(SELECT 1 FROM study_teaching_agent_bindings b WHERE b.runtime_id=NEW.id AND b.external_agent_id=NEW.external_agent_id) THEN
   RAISE EXCEPTION 'QA and teaching canonical agents must differ' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_letta_conversations' THEN
  IF NEW.external_conversation_id IS NOT NULL AND EXISTS(SELECT 1 FROM study_teaching_conversations c WHERE c.runtime_id=NEW.runtime_id AND c.external_conversation_id=NEW.external_conversation_id) THEN
   RAISE EXCEPTION 'QA and teaching canonical conversations must differ' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_letta_conversations' THEN`);
export const TEACHING_GUARD = `
DECLARE allowed text[];
BEGIN
 IF TG_OP='UPDATE' THEN
  allowed:=CASE TG_TABLE_NAME
   WHEN 'study_teaching_agent_bindings' THEN ARRAY['external_agent_id','status','updated_at']
   WHEN 'study_teaching_conversations' THEN ARRAY['external_conversation_id','active','status','updated_at']
   WHEN 'study_lesson_agent_turns' THEN ARRAY['disposition','delivery_id','delivered_session_version','updated_at']
   ELSE ARRAY[]::text[] END;
  IF to_jsonb(NEW)-allowed IS DISTINCT FROM to_jsonb(OLD)-allowed THEN
   RAISE EXCEPTION 'Teaching identity and context are immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='study_teaching_agent_bindings' THEN
   IF OLD.external_agent_id IS NOT NULL AND NEW.external_agent_id IS DISTINCT FROM OLD.external_agent_id THEN RAISE EXCEPTION 'Teaching canonical agent is immutable' USING ERRCODE='23514'; END IF;
   IF OLD.status='retired' AND NEW.status<>'retired' THEN RAISE EXCEPTION 'Teaching retired binding is terminal' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='study_teaching_conversations' THEN
   IF OLD.external_conversation_id IS NOT NULL AND NEW.external_conversation_id IS DISTINCT FROM OLD.external_conversation_id THEN RAISE EXCEPTION 'Teaching canonical conversation is immutable' USING ERRCODE='23514'; END IF;
   IF (NOT OLD.active OR OLD.status='retired') AND (NEW.active OR NEW.status<>'retired') THEN RAISE EXCEPTION 'Teaching retired conversation is terminal' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='study_lesson_agent_turns' THEN
   IF OLD.disposition<>'active' AND (NEW.disposition,NEW.delivery_id,NEW.delivered_session_version) IS DISTINCT FROM (OLD.disposition,OLD.delivery_id,OLD.delivered_session_version) THEN RAISE EXCEPTION 'Teaching turn disposition is terminal' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF TG_OP='INSERT' THEN
  IF NOT EXISTS(SELECT 1 FROM study_memory_epochs e WHERE e.user_id=NEW.user_id AND e.epoch=NEW.epoch AND e.state='active') THEN
   RAISE EXCEPTION 'Teaching memory epoch is inactive' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_teaching_agent_bindings' THEN
  IF NEW.external_agent_id IS NOT NULL AND EXISTS(SELECT 1 FROM study_letta_runtimes r WHERE r.id=NEW.runtime_id AND r.external_agent_id=NEW.external_agent_id) THEN RAISE EXCEPTION 'Teaching and QA canonical agents must differ' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_TABLE_NAME='study_teaching_conversations' THEN
  IF NEW.external_conversation_id IS NOT NULL AND EXISTS(SELECT 1 FROM study_letta_conversations c WHERE c.runtime_id=NEW.runtime_id AND c.external_conversation_id=NEW.external_conversation_id) THEN
   RAISE EXCEPTION 'Teaching and QA canonical conversations must differ' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM study_teaching_agent_bindings b JOIN study_lesson_sessions l ON l.learner_id=b.learner_id AND l.user_id=b.user_id
   WHERE b.id=NEW.agent_binding_id AND b.user_id=NEW.user_id AND b.epoch=NEW.epoch AND b.runtime_id=NEW.runtime_id
   AND l.id=NEW.lesson_session_id AND l.study_set_id=NEW.study_set_id) THEN
   RAISE EXCEPTION 'Teaching conversation ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_lesson_agent_turns' THEN
  IF NOT EXISTS(SELECT 1 FROM study_generation_jobs j JOIN study_lesson_sessions l ON l.id=NEW.session_id
   JOIN study_teaching_agent_bindings b ON b.id=NEW.agent_binding_id
   WHERE j.id=NEW.job_id AND j.user_id=NEW.user_id AND j.study_set_id=NEW.study_set_id AND j.kind='lesson_turn'
   AND j.input_snapshot->>'promptVersion'='lesson-turn-v1' AND j.input_snapshot->>'schemaVersion'='4' AND j.input_snapshot->'sources'='[]'::jsonb
   AND j.input_snapshot->'teaching'=NEW.context_snapshot AND NEW.context_snapshot->>'snapshotSha256'=NEW.context_sha256
   AND NEW.context_snapshot->'scope'->>'bindingId'=NEW.agent_binding_id::text
   AND NEW.context_snapshot->'scope'->>'userId'=NEW.user_id::text
   AND NEW.context_snapshot->'scope'->>'studySetId'=NEW.study_set_id::text
   AND NEW.context_snapshot->'scope'->>'learnerId'=NEW.learner_id::text
   AND NEW.context_snapshot->'scope'->>'sessionId'=NEW.session_id::text
   AND NEW.context_snapshot->'scope'->>'sessionVersion'=NEW.session_version::text
   AND NEW.context_snapshot->'scope'->>'epoch'=NEW.epoch::text
   AND NEW.context_snapshot->'scope'->>'courseId'=NEW.course_id::text
   AND NEW.context_snapshot->'scope'->>'courseVersion'=NEW.course_version::text
   AND NEW.context_snapshot->'scope'->>'learnerCardVersion'=NEW.learner_card_version::text
   AND NEW.context_snapshot->'scope'->>'questionId'=NEW.question_id
   AND NEW.context_snapshot->'scope'->>'questionVersion'='1'
   AND l.user_id=NEW.user_id AND l.study_set_id=NEW.study_set_id AND l.learner_id=NEW.learner_id
   AND l.course_id=NEW.course_id AND l.course_version=NEW.course_version
   AND EXISTS(SELECT 1 FROM study_learner_card_versions v WHERE v.learner_id=NEW.learner_id AND v.user_id=NEW.user_id AND v.version=NEW.learner_card_version)
   AND b.user_id=NEW.user_id AND b.learner_id=NEW.learner_id AND b.epoch=NEW.epoch) THEN
   RAISE EXCEPTION 'Teaching turn frozen context mismatch' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' AND NOT EXISTS(SELECT 1 FROM study_lesson_sessions l WHERE l.id=NEW.session_id AND l.version=NEW.session_version AND l.status='active' AND l.step_index=NEW.step_index AND l.mainline->>l.step_index=NEW.question_id) THEN
   RAISE EXCEPTION 'Teaching turn requires current active lesson' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;

export const TEACHING_SQL = `
ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade','read_article','lesson_turn'));
ALTER TABLE study_letta_runtimes DROP CONSTRAINT study_letta_runtimes_check;
CREATE TABLE study_teaching_agent_bindings(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,learner_id uuid NOT NULL,role text NOT NULL DEFAULT 'teaching' CHECK(role='teaching'),epoch integer NOT NULL,runtime_id uuid NOT NULL,
 external_agent_id text CHECK(char_length(external_agent_id) BETWEEN 1 AND 256 AND external_agent_id !~ '[[:cntrl:]]'),
 status text NOT NULL DEFAULT 'intent' CHECK(status IN('intent','ready','retired')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(runtime_id,user_id,epoch) REFERENCES study_letta_runtimes(id,user_id,epoch) ON DELETE CASCADE,
 CHECK(status<>'ready' OR external_agent_id IS NOT NULL),UNIQUE(user_id,learner_id,role,epoch),UNIQUE(id,user_id,epoch,runtime_id)
);
CREATE UNIQUE INDEX teaching_canonical_agent ON study_teaching_agent_bindings(runtime_id,external_agent_id) WHERE external_agent_id IS NOT NULL;
CREATE TABLE study_teaching_conversations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,epoch integer NOT NULL,runtime_id uuid NOT NULL,agent_binding_id uuid NOT NULL,study_set_id uuid NOT NULL,lesson_session_id uuid NOT NULL,
 context_version integer NOT NULL CHECK(context_version>0),active boolean NOT NULL DEFAULT true,status text NOT NULL DEFAULT 'intent' CHECK(status IN('intent','ready','unknown','retired')),
 external_conversation_id text CHECK(char_length(external_conversation_id) BETWEEN 1 AND 256 AND external_conversation_id !~ '[[:cntrl:]]'),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(agent_binding_id,user_id,epoch,runtime_id) REFERENCES study_teaching_agent_bindings(id,user_id,epoch,runtime_id) ON DELETE CASCADE,
 FOREIGN KEY(lesson_session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 CHECK(status<>'ready' OR external_conversation_id IS NOT NULL),UNIQUE(lesson_session_id,epoch,context_version),UNIQUE(id,user_id,epoch,runtime_id,study_set_id)
);
CREATE UNIQUE INDEX teaching_one_active_context ON study_teaching_conversations(lesson_session_id,epoch) WHERE active;
CREATE UNIQUE INDEX teaching_canonical_context ON study_teaching_conversations(runtime_id,external_conversation_id) WHERE external_conversation_id IS NOT NULL;
CREATE TABLE study_lesson_agent_turns(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),job_id uuid NOT NULL UNIQUE,user_id uuid NOT NULL,study_set_id uuid NOT NULL,learner_id uuid NOT NULL,epoch integer NOT NULL,agent_binding_id uuid NOT NULL,
 session_id uuid NOT NULL,session_version integer NOT NULL CHECK(session_version>0),course_id uuid NOT NULL,course_version integer NOT NULL CHECK(course_version>0),learner_card_version integer NOT NULL CHECK(learner_card_version>0),step_index integer NOT NULL CHECK(step_index BETWEEN 0 AND 6),question_id text NOT NULL,
 context_snapshot jsonb NOT NULL CHECK(jsonb_typeof(context_snapshot)='object'),context_sha256 text NOT NULL CHECK(context_sha256~'^[a-f0-9]{64}$'),
 disposition text NOT NULL DEFAULT 'active' CHECK(disposition IN('active','discarded','delivered')),delivery_id uuid,delivered_session_version integer CHECK(delivered_session_version>session_version),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((disposition='delivered' AND delivered_session_version IS NOT NULL) OR (disposition<>'delivered' AND delivery_id IS NULL AND delivered_session_version IS NULL)),
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,learner_card_version) REFERENCES study_learner_card_versions(learner_id,version) ON DELETE CASCADE,
 FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(agent_binding_id) REFERENCES study_teaching_agent_bindings(id) ON DELETE CASCADE,
 FOREIGN KEY(delivery_id,user_id,study_set_id,session_id) REFERENCES study_lesson_deliveries(id,user_id,study_set_id,session_id) ON DELETE CASCADE,
 UNIQUE(job_id,user_id,epoch,context_sha256)
);
CREATE INDEX teaching_turn_session_history ON study_lesson_agent_turns(user_id,session_id,created_at,id);
ALTER TABLE study_letta_submissions ALTER COLUMN conversation_id DROP NOT NULL;
ALTER TABLE study_letta_submissions ALTER COLUMN source_scope_sha256 DROP NOT NULL;
ALTER TABLE study_letta_submissions ADD COLUMN execution_kind text NOT NULL DEFAULT 'qa' CHECK(execution_kind IN('qa','teaching'));
ALTER TABLE study_letta_submissions ADD COLUMN teaching_conversation_id uuid;
ALTER TABLE study_letta_submissions ADD COLUMN teaching_context_sha256 text CHECK(teaching_context_sha256~'^[a-f0-9]{64}$');
ALTER TABLE study_letta_submissions ADD CONSTRAINT teaching_submission_role CHECK(
 (execution_kind='qa' AND conversation_id IS NOT NULL AND source_scope_sha256 IS NOT NULL AND teaching_conversation_id IS NULL AND teaching_context_sha256 IS NULL)
 OR (execution_kind='teaching' AND conversation_id IS NULL AND source_scope_sha256 IS NULL AND teaching_conversation_id IS NOT NULL AND teaching_context_sha256 IS NOT NULL));
ALTER TABLE study_letta_submissions ADD FOREIGN KEY(teaching_conversation_id,user_id,epoch,runtime_id,study_set_id) REFERENCES study_teaching_conversations(id,user_id,epoch,runtime_id,study_set_id) ON DELETE CASCADE;
ALTER TABLE study_letta_submissions ADD FOREIGN KEY(job_id,user_id,epoch,teaching_context_sha256) REFERENCES study_lesson_agent_turns(job_id,user_id,epoch,context_sha256) ON DELETE CASCADE;
CREATE OR REPLACE FUNCTION studyc_letta_guard() RETURNS trigger AS $$${TEACHING_LETTA_GUARD}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_teaching_guard() RETURNS trigger AS $$${TEACHING_GUARD}$$ LANGUAGE plpgsql;
${TEACHING_TABLES.map(table=>`CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_teaching_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join('\n')}
`;
