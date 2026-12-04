export const CLASSROOM_TABLES=['study_classroom_sessions','study_classroom_attempts','study_classroom_deliveries','study_classroom_events','study_classroom_commands'] as const;
export const CLASSROOM_GUARD=`
DECLARE allowed text[];
BEGIN
 IF TG_OP='UPDATE' THEN
  allowed:=CASE TG_TABLE_NAME WHEN 'study_classroom_sessions' THEN ARRAY['version','status','step_index','draft','updated_at','completed_at'] WHEN 'study_classroom_deliveries' THEN ARRAY['status','acknowledged_at'] ELSE ARRAY[]::text[] END;
  IF to_jsonb(NEW)-allowed IS DISTINCT FROM to_jsonb(OLD)-allowed THEN RAISE EXCEPTION 'Classroom history is immutable' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='study_classroom_sessions' THEN
   IF OLD.status='completed' OR NEW.version<>OLD.version+1 OR NEW.step_index<OLD.step_index OR NEW.step_index>OLD.step_index+1 THEN RAISE EXCEPTION 'Invalid classroom transition' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='study_classroom_deliveries' THEN
   IF OLD.status<>'issued' OR NEW.status<>'acknowledged' OR NEW.acknowledged_at IS NULL THEN RAISE EXCEPTION 'Invalid classroom delivery transition' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF TG_TABLE_NAME IN('study_classroom_attempts','study_classroom_events','study_classroom_deliveries') THEN
  IF NOT EXISTS(SELECT 1 FROM study_classroom_sessions s WHERE s.id=NEW.session_id AND s.user_id=NEW.user_id AND NEW.step_index<jsonb_array_length(s.step_ids) AND s.step_ids->>NEW.step_index=NEW.step_id) THEN RAISE EXCEPTION 'Classroom step ownership mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;`;
export const CLASSROOM_SQL=`
CREATE TABLE study_classroom_sessions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,course_id text NOT NULL CHECK(course_id~'^[a-z][a-z0-9-]{1,79}$'),course_version integer NOT NULL CHECK(course_version>0),learner_id uuid,learner_card_version integer,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),status text NOT NULL DEFAULT 'active' CHECK(status IN('active','paused','completed')),step_index integer NOT NULL DEFAULT 0 CHECK(step_index>=0),step_ids jsonb NOT NULL CHECK(jsonb_typeof(step_ids)='array' AND jsonb_array_length(step_ids) BETWEEN 1 AND 30),
 content_snapshot jsonb NOT NULL CHECK(jsonb_typeof(content_snapshot)='object'),content_sha256 text NOT NULL CHECK(content_sha256~'^[a-f0-9]{64}$'),preferences jsonb NOT NULL CHECK(jsonb_typeof(preferences)='object'),draft jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,
 CHECK((learner_id IS NULL)=(learner_card_version IS NULL)),CHECK((status='completed' AND step_index=jsonb_array_length(step_ids) AND completed_at IS NOT NULL) OR(status<>'completed' AND step_index<jsonb_array_length(step_ids) AND completed_at IS NULL)),UNIQUE(id,user_id),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE,FOREIGN KEY(learner_id,learner_card_version) REFERENCES study_learner_card_versions(learner_id,version) ON DELETE CASCADE
);
CREATE UNIQUE INDEX study_classroom_one_open ON study_classroom_sessions(user_id,course_id) WHERE status IN('active','paused');
CREATE TABLE study_classroom_attempts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,session_id uuid NOT NULL,step_index integer NOT NULL CHECK(step_index>=0),step_id text NOT NULL,number integer NOT NULL CHECK(number>0),response jsonb NOT NULL CHECK(jsonb_typeof(response)='object'),grade jsonb NOT NULL CHECK(jsonb_typeof(grade)='object'),help_level text NOT NULL CHECK(help_level IN('I','P','E','unknown')),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,step_index,number),FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE
);
CREATE TABLE study_classroom_deliveries(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,session_id uuid NOT NULL,step_index integer NOT NULL CHECK(step_index>=0),step_id text NOT NULL,help_id text NOT NULL,level text NOT NULL CHECK(level IN('P','E')),text text NOT NULL CHECK(length(text) BETWEEN 1 AND 6000),source text NOT NULL DEFAULT 'reviewed_course' CHECK(source IN('reviewed_course','model')),external_turn_id uuid,status text NOT NULL DEFAULT 'issued' CHECK(status IN('issued','acknowledged')),created_at timestamptz NOT NULL DEFAULT now(),acknowledged_at timestamptz,
 CHECK((source='model')=(external_turn_id IS NOT NULL)),CHECK((status='acknowledged')=(acknowledged_at IS NOT NULL)),UNIQUE(session_id,step_index,help_id),UNIQUE(id,user_id,session_id),FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE
);
CREATE TABLE study_classroom_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,session_id uuid NOT NULL,sequence integer NOT NULL CHECK(sequence>0),step_index integer NOT NULL CHECK(step_index>=0),step_id text NOT NULL,kind text NOT NULL CHECK(kind~'^[a-z_]{1,40}$'),data jsonb NOT NULL CHECK(jsonb_typeof(data)='object'),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,sequence),FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE
);
CREATE TABLE study_classroom_commands(
 user_id uuid NOT NULL,client_request_id uuid NOT NULL,session_id uuid NOT NULL,action text NOT NULL CHECK(action~'^[a-z_]{1,40}$'),request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),session_version integer NOT NULL CHECK(session_version>0),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,client_request_id),FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE
);
CREATE FUNCTION studyc_classroom_guard() RETURNS trigger AS $$${CLASSROOM_GUARD}$$ LANGUAGE plpgsql;
${CLASSROOM_TABLES.map(table=>`CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_classroom_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join('\n')}
`;
