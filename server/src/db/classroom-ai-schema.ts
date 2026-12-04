export const CLASSROOM_AI_TABLES=['study_classroom_ai_sets','study_classroom_ai_turns','study_classroom_ai_commands'] as const;
export const CLASSROOM_AI_GUARD=`
DECLARE allowed text[];
BEGIN
 IF TG_OP='UPDATE' THEN
  allowed:=CASE TG_TABLE_NAME WHEN 'study_classroom_ai_turns' THEN ARRAY['study_set_id','material_id','thread_id','job_id','disposition','delivery_id','applied_session_version','error_code','updated_at'] ELSE ARRAY[]::text[] END;
  IF to_jsonb(NEW)-allowed IS DISTINCT FROM to_jsonb(OLD)-allowed THEN RAISE EXCEPTION 'Classroom AI frozen input is immutable' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='study_classroom_ai_turns' THEN
   IF (OLD.study_set_id IS NOT NULL AND NEW.study_set_id IS DISTINCT FROM OLD.study_set_id) OR(OLD.material_id IS NOT NULL AND NEW.material_id IS DISTINCT FROM OLD.material_id) OR(OLD.thread_id IS NOT NULL AND NEW.thread_id IS DISTINCT FROM OLD.thread_id) OR(OLD.job_id IS NOT NULL AND NEW.job_id IS DISTINCT FROM OLD.job_id) THEN RAISE EXCEPTION 'Classroom AI mapping cannot change' USING ERRCODE='23514'; END IF;
   IF OLD.disposition<>'active' AND NEW.disposition IS DISTINCT FROM OLD.disposition THEN RAISE EXCEPTION 'Classroom AI terminal disposition is immutable' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_classroom_ai_turns' THEN
  IF NEW.study_set_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_classroom_ai_sets p WHERE p.session_id=NEW.session_id AND p.user_id=NEW.user_id AND p.study_set_id=NEW.study_set_id) THEN RAISE EXCEPTION 'Classroom AI private source ownership mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.material_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_materials m WHERE m.id=NEW.material_id AND m.user_id=NEW.user_id AND m.study_set_id=NEW.study_set_id AND m.version=1) THEN RAISE EXCEPTION 'Classroom AI material ownership mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.thread_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_chat_threads t WHERE t.id=NEW.thread_id AND t.user_id=NEW.user_id AND t.study_set_id=NEW.study_set_id) THEN RAISE EXCEPTION 'Classroom AI thread ownership mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.job_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_chat_turns t JOIN study_generation_jobs j ON j.id=t.job_id WHERE t.job_id=NEW.job_id AND t.thread_id=NEW.thread_id AND t.user_id=NEW.user_id AND j.user_id=NEW.user_id AND j.study_set_id=NEW.study_set_id AND j.kind='chat_answer') THEN RAISE EXCEPTION 'Classroom AI job ownership mismatch' USING ERRCODE='23514'; END IF;
  IF NEW.delivery_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM study_classroom_deliveries d WHERE d.id=NEW.delivery_id AND d.user_id=NEW.user_id AND d.session_id=NEW.session_id AND d.source='model' AND d.external_turn_id=NEW.id AND d.level='E') THEN RAISE EXCEPTION 'Classroom AI delivery ownership mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;`;
export const CLASSROOM_AI_SQL=`
CREATE TABLE study_classroom_ai_sets(
 session_id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL UNIQUE,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(session_id,user_id,study_set_id),
 FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE,FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE
);
CREATE TABLE study_classroom_ai_turns(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,session_id uuid NOT NULL,client_request_id uuid NOT NULL,request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),apply_key uuid NOT NULL UNIQUE,
 session_version integer NOT NULL CHECK(session_version>0),step_id text NOT NULL,epoch integer NOT NULL CHECK(epoch>0),question text NOT NULL CHECK(length(question) BETWEEN 1 AND 1000),generation_question text NOT NULL CHECK(length(generation_question) BETWEEN 1 AND 2000),source_body text NOT NULL CHECK(length(source_body) BETWEEN 1 AND 60000),context_snapshot jsonb NOT NULL CHECK(jsonb_typeof(context_snapshot)='object'),context_sha256 text NOT NULL CHECK(context_sha256~'^[a-f0-9]{64}$'),
 study_set_id uuid,material_id uuid,thread_id uuid,job_id uuid UNIQUE,disposition text NOT NULL DEFAULT 'active' CHECK(disposition IN('active','applied','discarded')),delivery_id uuid,applied_session_version integer,error_code text CHECK(error_code~'^[a-z_]{1,80}$'),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((disposition='applied')=(delivery_id IS NOT NULL AND applied_session_version IS NOT NULL)),CHECK(material_id IS NULL OR study_set_id IS NOT NULL),CHECK(thread_id IS NULL OR study_set_id IS NOT NULL),CHECK(job_id IS NULL OR material_id IS NOT NULL AND thread_id IS NOT NULL),
 UNIQUE(id,user_id),UNIQUE(user_id,client_request_id),FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE,FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(material_id) REFERENCES study_materials(id) ON DELETE CASCADE,FOREIGN KEY(thread_id,user_id) REFERENCES study_chat_threads(id,user_id) ON DELETE CASCADE,FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,FOREIGN KEY(delivery_id,user_id,session_id) REFERENCES study_classroom_deliveries(id,user_id,session_id) ON DELETE CASCADE
);
CREATE TABLE study_classroom_ai_commands(
 user_id uuid NOT NULL,client_request_id uuid NOT NULL,turn_id uuid NOT NULL,mode text NOT NULL CHECK(mode IN('assemble','retry')),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,client_request_id),FOREIGN KEY(turn_id,user_id) REFERENCES study_classroom_ai_turns(id,user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX study_classroom_ai_one_active ON study_classroom_ai_turns(user_id,session_id) WHERE disposition='active' AND job_id IS NULL;
CREATE FUNCTION studyc_classroom_ai_guard() RETURNS trigger AS $$${CLASSROOM_AI_GUARD}$$ LANGUAGE plpgsql;
${CLASSROOM_AI_TABLES.map(table=>`CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_classroom_ai_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join('\n')}
`;
