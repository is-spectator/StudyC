export const LESSON_TABLES = ["study_lesson_sessions", "study_lesson_deliveries", "study_lesson_attempts", "study_lesson_events", "study_lesson_commands", "study_lesson_outbox"] as const;
export const LESSON_GUARD = `
BEGIN
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='study_lesson_sessions' THEN
   IF to_jsonb(NEW)-ARRAY['version','status','step_index','draft','updated_at','completed_at'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['version','status','step_index','draft','updated_at','completed_at']
    OR NEW.version<>OLD.version+1 OR OLD.status='completed' OR NEW.step_index<OLD.step_index OR NEW.step_index>OLD.step_index+1 THEN
    RAISE EXCEPTION 'Lesson identity and history are immutable' USING ERRCODE='23514';
   END IF;
  ELSIF TG_TABLE_NAME='study_lesson_deliveries' THEN
   IF to_jsonb(NEW)-ARRAY['status','acknowledged_at'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['status','acknowledged_at']
    OR OLD.status<>'issued' OR NEW.status<>'acknowledged' OR NEW.acknowledged_at IS NULL THEN
    RAISE EXCEPTION 'Lesson delivery is immutable' USING ERRCODE='23514';
   END IF;
  ELSIF NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'Lesson evidence is append only' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='INSERT' AND TG_TABLE_NAME='study_lesson_sessions' THEN
  IF NOT EXISTS(SELECT 1 FROM study_courses c WHERE c.id=NEW.course_id AND c.user_id=NEW.user_id AND c.study_set_id=NEW.study_set_id
    AND c.version=NEW.course_version AND c.learner_id=NEW.learner_id AND c.learner_card_version=NEW.learner_card_version AND c.status='confirmed') THEN
   RAISE EXCEPTION 'Lesson course ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;
export const LESSON_SQL = `
CREATE TABLE study_lesson_sessions(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,course_id uuid NOT NULL,course_version integer NOT NULL,
 learner_id uuid NOT NULL,learner_card_version integer NOT NULL,version integer NOT NULL CHECK(version>0),
 status text NOT NULL CHECK(status IN('active','paused','completed')),step_index integer NOT NULL CHECK(step_index BETWEEN 0 AND 7),
 mainline jsonb NOT NULL CHECK(jsonb_typeof(mainline)='array' AND jsonb_array_length(mainline)=7),
 context_question_id text NOT NULL CHECK(context_question_id IN('I01','I02')),
 content_snapshot jsonb NOT NULL CHECK(jsonb_typeof(content_snapshot)='object'),content_sha256 text NOT NULL CHECK(content_sha256~'^[a-f0-9]{64}$'),
 pack_snapshot jsonb NOT NULL CHECK(jsonb_typeof(pack_snapshot)='object'),pack_sha256 text NOT NULL CHECK(pack_sha256~'^[a-f0-9]{64}$'),
 draft jsonb CHECK(draft IS NULL OR jsonb_typeof(draft)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,
 CHECK((status='completed' AND step_index=7 AND completed_at IS NOT NULL) OR (status<>'completed' AND step_index<7 AND completed_at IS NULL)),
 FOREIGN KEY(course_id,user_id,study_set_id) REFERENCES study_courses(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(course_id,course_version) REFERENCES study_course_versions(course_id,version) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,learner_card_version) REFERENCES study_learner_card_versions(learner_id,version) ON DELETE CASCADE,
 UNIQUE(id,user_id,study_set_id),UNIQUE(id,user_id,learner_id)
);
CREATE UNIQUE INDEX lesson_one_open_course ON study_lesson_sessions(user_id,course_id) WHERE status IN('active','paused');
CREATE TABLE study_lesson_deliveries(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,session_id uuid NOT NULL,step_index integer NOT NULL,question_id text NOT NULL,
 help_id text NOT NULL,kind text NOT NULL CHECK(kind IN('instruction','hint')),level text NOT NULL CHECK(level IN('P','E')),text text NOT NULL,
 status text NOT NULL DEFAULT 'issued' CHECK(status IN('issued','acknowledged')),created_at timestamptz NOT NULL DEFAULT now(),acknowledged_at timestamptz,
 CHECK((status='issued' AND acknowledged_at IS NULL) OR (status='acknowledged' AND acknowledged_at IS NOT NULL)),
 FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 UNIQUE(session_id,step_index,help_id),UNIQUE(id,user_id,study_set_id,session_id)
);
CREATE TABLE study_lesson_attempts(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,session_id uuid NOT NULL,step_index integer NOT NULL,question_id text NOT NULL,
 number integer NOT NULL CHECK(number>0),response jsonb NOT NULL,help_snapshot jsonb NOT NULL,checks jsonb NOT NULL,analysis jsonb,
 question_fingerprint text NOT NULL CHECK(question_fingerprint~'^[a-f0-9]{64}$'),graph_fingerprint text CHECK(graph_fingerprint~'^[a-f0-9]{64}$'),
 submitted_at timestamptz NOT NULL DEFAULT now(),UNIQUE(session_id,step_index,number),
 FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE
);
CREATE TABLE study_lesson_events(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,session_id uuid NOT NULL,learner_id uuid NOT NULL,
 sequence integer NOT NULL CHECK(sequence>0),step_index integer NOT NULL,question_id text,kind text NOT NULL,data jsonb NOT NULL,
 question_fingerprint text NOT NULL CHECK(question_fingerprint~'^[a-f0-9]{64}$'),graph_fingerprint text CHECK(graph_fingerprint~'^[a-f0-9]{64}$'),
 exposure_level text CHECK(exposure_level IN('seen','P','E','unknown')),delivery_id uuid,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,sequence),
 FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(session_id,user_id,learner_id) REFERENCES study_lesson_sessions(id,user_id,learner_id) ON DELETE CASCADE,
 FOREIGN KEY(delivery_id,user_id,study_set_id,session_id) REFERENCES study_lesson_deliveries(id,user_id,study_set_id,session_id) ON DELETE CASCADE
);
CREATE INDEX lesson_exposure_lookup ON study_lesson_events(user_id,learner_id,question_fingerprint,graph_fingerprint);
CREATE TABLE study_lesson_commands(
 user_id uuid NOT NULL,client_request_id uuid NOT NULL,study_set_id uuid NOT NULL,session_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN('start','submit','next','skip','pause','resume','request_help','ack_help')),
 request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),session_version integer NOT NULL CHECK(session_version>0),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,client_request_id),FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE
);
CREATE TABLE study_lesson_outbox(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,session_id uuid NOT NULL,learner_id uuid NOT NULL,session_version integer NOT NULL CHECK(session_version>0),
 topic text NOT NULL CHECK(topic='rebuild_learning_evidence.v1'),payload jsonb NOT NULL,status text NOT NULL DEFAULT 'queued' CHECK(status='queued'),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,session_version),FOREIGN KEY(session_id,user_id,study_set_id) REFERENCES study_lesson_sessions(id,user_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(session_id,user_id,learner_id) REFERENCES study_lesson_sessions(id,user_id,learner_id) ON DELETE CASCADE
);
CREATE FUNCTION studyc_lesson_guard() RETURNS trigger AS $$${LESSON_GUARD}$$ LANGUAGE plpgsql;
${LESSON_TABLES.map((table) => `CREATE TRIGGER lesson_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_lesson_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join("\n")}
`;
