export const LETTA_TABLES = [
  "study_memory_epochs",
  "study_letta_runtimes",
  "study_letta_conversations",
  "study_letta_job_contexts",
  "study_letta_submissions",
  "study_letta_events",
  "study_memory_candidates",
  "study_memory_outbox",
] as const;
export const LETTA_GUARD = `
DECLARE allowed text[];
BEGIN
 IF TG_OP='UPDATE' THEN
  allowed:=CASE TG_TABLE_NAME
   WHEN 'study_memory_epochs' THEN ARRAY['state','updated_at']
   WHEN 'study_letta_runtimes' THEN ARRAY['status','external_agent_id','error_code','updated_at']
   WHEN 'study_letta_conversations' THEN ARRAY['active','status','external_conversation_id','updated_at']
   WHEN 'study_letta_submissions' THEN ARRAY['status','run_ids','checkpoint','submitted_at','accepted_at','terminal_at','updated_at','error_code']
   WHEN 'study_memory_candidates' THEN ARRAY['status','confirmed_at']
   WHEN 'study_memory_outbox' THEN ARRAY['status','attempt_count','lease_token','lease_expires_at','error_code','updated_at','runtime_id']
   ELSE ARRAY[]::text[] END;
  IF to_jsonb(NEW)-allowed IS DISTINCT FROM to_jsonb(OLD)-allowed THEN
   RAISE EXCEPTION 'Letta mapping identity is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='study_letta_runtimes' AND to_jsonb(OLD)->>'external_agent_id' IS NOT NULL AND to_jsonb(NEW)->>'external_agent_id' IS DISTINCT FROM to_jsonb(OLD)->>'external_agent_id' THEN
   RAISE EXCEPTION 'Canonical agent is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='study_letta_conversations' AND to_jsonb(OLD)->>'external_conversation_id' IS NOT NULL AND to_jsonb(NEW)->>'external_conversation_id' IS DISTINCT FROM to_jsonb(OLD)->>'external_conversation_id' THEN
   RAISE EXCEPTION 'Canonical conversation is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='study_memory_outbox' AND to_jsonb(OLD)->>'runtime_id' IS NOT NULL AND to_jsonb(NEW)->>'runtime_id' IS DISTINCT FROM to_jsonb(OLD)->>'runtime_id' THEN
   RAISE EXCEPTION 'Memory projection target is immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_letta_conversations' THEN
 IF NOT EXISTS(SELECT 1 FROM study_chat_threads t WHERE t.id=NEW.thread_id AND t.user_id=NEW.user_id AND t.study_set_id=NEW.study_set_id) THEN
  RAISE EXCEPTION 'Conversation ownership mismatch' USING ERRCODE='23514';
 END IF; END IF;
 IF TG_TABLE_NAME='study_letta_submissions' THEN
 IF NOT EXISTS(
  SELECT 1 FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id
  JOIN study_chat_turns t ON t.job_id=j.id JOIN study_letta_conversations c ON c.id=NEW.conversation_id
  WHERE a.id=NEW.attempt_id AND j.id=NEW.job_id AND a.user_id=NEW.user_id AND j.user_id=NEW.user_id
  AND j.study_set_id=NEW.study_set_id AND t.thread_id=c.thread_id AND c.source_scope_sha256=NEW.source_scope_sha256) THEN
  RAISE EXCEPTION 'Submission ownership mismatch' USING ERRCODE='23514';
 END IF; END IF;
 IF TG_OP='INSERT' AND TG_TABLE_NAME IN('study_letta_runtimes','study_letta_conversations','study_letta_job_contexts','study_letta_submissions','study_memory_candidates','study_memory_outbox') THEN
  IF NOT EXISTS(SELECT 1 FROM study_memory_epochs e WHERE e.user_id=NEW.user_id AND e.epoch=NEW.epoch
   AND (e.state='active' OR (e.state='resetting' AND TG_TABLE_NAME IN('study_letta_runtimes','study_memory_outbox')))) THEN
   RAISE EXCEPTION 'Memory epoch is inactive' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_letta_job_contexts' THEN
  IF NOT EXISTS(SELECT 1 FROM study_generation_jobs j JOIN study_memory_epochs e ON e.user_id=j.user_id AND e.epoch=NEW.epoch
   WHERE j.id=NEW.job_id AND j.user_id=NEW.user_id AND j.study_set_id=NEW.study_set_id
   AND (NEW.thread_id IS NULL OR EXISTS(SELECT 1 FROM study_chat_threads t WHERE t.id=NEW.thread_id AND t.user_id=NEW.user_id AND t.study_set_id=NEW.study_set_id))
   AND (NEW.epoch=1 OR j.created_at>=e.created_at)) THEN
   RAISE EXCEPTION 'Job memory context mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_memory_candidates' THEN
 IF NOT EXISTS(SELECT 1 FROM study_generation_jobs j JOIN study_generation_attempts a ON a.job_id=j.id WHERE j.id=NEW.job_id AND j.user_id=NEW.user_id AND a.id=NEW.attempt_id AND a.user_id=NEW.user_id AND a.id=j.current_attempt_id AND j.status='succeeded' AND a.status='succeeded') THEN
  RAISE EXCEPTION 'Memory candidate requires a committed result' USING ERRCODE='23514';
 END IF; END IF;
 RETURN NEW;
END;`;
export const LETTA_SQL = `
CREATE TABLE study_memory_epochs(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,epoch integer NOT NULL CHECK(epoch>0),
 state text NOT NULL CHECK(state IN('active','resetting','revoked')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,epoch)
);
CREATE UNIQUE INDEX study_memory_one_live_epoch ON study_memory_epochs(user_id) WHERE state<>'revoked';
CREATE TABLE study_letta_runtimes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,epoch integer NOT NULL,runtime_key uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 sdk_version text NOT NULL CHECK(sdk_version='0.8.90'),app_version text NOT NULL CHECK(app_version='0.34.77'),node_version text NOT NULL CHECK(node_version='24.22.1'),
 external_agent_id text CHECK(char_length(external_agent_id) BETWEEN 1 AND 256 AND external_agent_id !~ '[[:cntrl:]]'),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','starting','ready','stopping','stopped','failed','quarantined','retired')),
 error_code text CHECK(error_code ~ '^[a-z_]{1,80}$'),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status<>'ready' OR external_agent_id IS NOT NULL),UNIQUE(user_id,epoch),UNIQUE(id,user_id,epoch),FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE
);
CREATE TABLE study_letta_conversations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,epoch integer NOT NULL,runtime_id uuid NOT NULL,
 study_set_id uuid NOT NULL,thread_id uuid NOT NULL,source_scope_sha256 text NOT NULL CHECK(source_scope_sha256 ~ '^[a-f0-9]{64}$'),
 context_version integer NOT NULL CHECK(context_version>0),active boolean NOT NULL DEFAULT true,
 status text NOT NULL DEFAULT 'intent' CHECK(status IN('intent','ready','unknown','retired')),
 external_conversation_id text CHECK(char_length(external_conversation_id) BETWEEN 1 AND 256 AND external_conversation_id !~ '[[:cntrl:]]'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(runtime_id,user_id,epoch) REFERENCES study_letta_runtimes(id,user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(thread_id,user_id) REFERENCES study_chat_threads(id,user_id) ON DELETE CASCADE,
 CHECK(status<>'ready' OR external_conversation_id IS NOT NULL),UNIQUE(thread_id,source_scope_sha256,epoch,context_version),UNIQUE(id,user_id,epoch,runtime_id,study_set_id)
);
CREATE UNIQUE INDEX study_letta_one_active_context ON study_letta_conversations(thread_id,source_scope_sha256,epoch) WHERE active;
CREATE UNIQUE INDEX study_letta_canonical_context ON study_letta_conversations(runtime_id,external_conversation_id) WHERE external_conversation_id IS NOT NULL;
CREATE TABLE study_letta_job_contexts(
 job_id uuid PRIMARY KEY,user_id uuid NOT NULL,epoch integer NOT NULL,study_set_id uuid NOT NULL,thread_id uuid,
 source_scope_sha256 text NOT NULL CHECK(source_scope_sha256 ~ '^[a-f0-9]{64}$'),profile_version integer,profile_fields jsonb NOT NULL CHECK(jsonb_typeof(profile_fields)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(thread_id,user_id) REFERENCES study_chat_threads(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,profile_version) REFERENCES study_learning_profile_versions(user_id,version) ON DELETE CASCADE,
 UNIQUE(job_id,user_id,epoch,source_scope_sha256)
);
CREATE TABLE study_letta_submissions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,epoch integer NOT NULL,runtime_id uuid NOT NULL,conversation_id uuid NOT NULL,study_set_id uuid NOT NULL,
 job_id uuid NOT NULL,attempt_id uuid NOT NULL UNIQUE REFERENCES study_generation_attempts(id) ON DELETE CASCADE,
 otid uuid NOT NULL DEFAULT gen_random_uuid(),request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),source_scope_sha256 text NOT NULL CHECK(source_scope_sha256 ~ '^[a-f0-9]{64}$'),
 status text NOT NULL DEFAULT 'intent' CHECK(status IN('intent','accepted','running','unknown','cancel_requested','stopped','succeeded','failed','quarantined')),
 run_ids text[] NOT NULL DEFAULT '{}',checkpoint jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(checkpoint)='object'),
 submitted_at timestamptz,accepted_at timestamptz,terminal_at timestamptz,error_code text CHECK(error_code ~ '^[a-z_]{1,80}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(conversation_id,user_id,epoch,runtime_id,study_set_id) REFERENCES study_letta_conversations(id,user_id,epoch,runtime_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(job_id,user_id,epoch,source_scope_sha256) REFERENCES study_letta_job_contexts(job_id,user_id,epoch,source_scope_sha256) ON DELETE CASCADE,
 UNIQUE(runtime_id,otid),UNIQUE(id,user_id)
);
CREATE TABLE study_letta_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),submission_id uuid NOT NULL,user_id uuid NOT NULL,event_key text NOT NULL CHECK(char_length(event_key) BETWEEN 1 AND 256),
 connection_key uuid,sequence bigint CHECK(sequence>=0),run_id text CHECK(char_length(run_id) BETWEEN 1 AND 256),
 kind text NOT NULL CHECK(kind IN('accepted','progress','terminal','tool','usage')),checkpoint jsonb NOT NULL CHECK(jsonb_typeof(checkpoint)='object'),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(submission_id,user_id) REFERENCES study_letta_submissions(id,user_id) ON DELETE CASCADE,
 UNIQUE(submission_id,event_key),UNIQUE(submission_id,connection_key,sequence)
);
CREATE TABLE study_memory_candidates(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,epoch integer NOT NULL,job_id uuid NOT NULL,
 attempt_id uuid NOT NULL REFERENCES study_generation_attempts(id) ON DELETE CASCADE,
 field_key text NOT NULL CHECK(field_key IN('goal','dailyMinutes','language','explanationStyle')),value jsonb NOT NULL,
 provenance text NOT NULL CHECK(provenance IN('explicit','inferred')),status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','confirmed','rejected','discarded')),
 created_at timestamptz NOT NULL DEFAULT now(),confirmed_at timestamptz,
 FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,UNIQUE(job_id,field_key)
);
CREATE TABLE study_memory_outbox(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,epoch integer NOT NULL,profile_version integer NOT NULL,runtime_id uuid,
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[a-f0-9]{64}$'),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN('queued','running','succeeded','failed','discarded')),attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count>=0),
 lease_token uuid,lease_expires_at timestamptz,error_code text CHECK(error_code ~ '^[a-z_]{1,80}$'),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(user_id,epoch) REFERENCES study_memory_epochs(user_id,epoch) ON DELETE CASCADE,
 FOREIGN KEY(user_id,profile_version) REFERENCES study_learning_profile_versions(user_id,version) ON DELETE CASCADE,
 FOREIGN KEY(runtime_id,user_id,epoch) REFERENCES study_letta_runtimes(id,user_id,epoch) ON DELETE CASCADE,
 UNIQUE(user_id,epoch,profile_version),CHECK((lease_token IS NULL)=(lease_expires_at IS NULL))
);
CREATE FUNCTION studyc_letta_guard() RETURNS trigger AS $$${LETTA_GUARD}$$ LANGUAGE plpgsql;
${LETTA_TABLES.map((table) => `CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_letta_guard();\nCREATE TRIGGER active_user_write BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join("\n")}
`;
