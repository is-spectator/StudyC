/** Append only. Dependencies come first so historical fixtures can drop in reverse order. */
export const PA_TABLES = [
  "study_pa_preferences",
  "study_pa_tasks",
  "study_pa_lesson_visits",
  "study_pa_commands",
  "study_pa_attempts",
  "study_pa_events",
  "study_pa_enrollments",
] as const;

// Bind every source to the actual learner, including when a historical classroom
// has no learner. Do not change the key or fingerprint of the v37 source tables.
export const PA_GUARD = `
DECLARE allowed text[];
BEGIN
 IF TG_OP = 'UPDATE' THEN
  CASE TG_TABLE_NAME
   WHEN 'study_pa_preferences' THEN
    allowed := ARRAY['version','epoch','followup_enabled','budget_date','budget_minutes','snoozed_date','activity_cutoff','updated_at'];
    IF NEW.version <> OLD.version+1 OR NEW.epoch NOT IN (OLD.epoch, OLD.epoch+1)
     OR (OLD.activity_cutoff IS NOT NULL AND (NEW.activity_cutoff IS NULL OR NEW.activity_cutoff < OLD.activity_cutoff)) THEN
     RAISE EXCEPTION 'Invalid PA preference transition' USING ERRCODE='23514';
    END IF;
   WHEN 'study_pa_tasks' THEN
    allowed := ARRAY['version','status','draft','draft_revision','help_level','updated_at','finished_at'];
    IF OLD.status NOT IN ('reserved','active') OR NEW.version <> OLD.version+1
     OR (OLD.status='active' AND NEW.status='reserved')
     OR NEW.draft_revision <> OLD.draft_revision + (NEW.draft IS DISTINCT FROM OLD.draft)::int THEN
     RAISE EXCEPTION 'Invalid PA task transition' USING ERRCODE='23514';
    END IF;
    IF OLD.status='reserved' AND NEW.status='active' THEN
     allowed := allowed || ARRAY['shown_at'];
    END IF;
    -- PA-13 can replace an unseen, invalidated reservation in one transaction.
    -- Neither a draft edit nor reopening an exposed task may change the item.
    IF OLD.status='reserved' AND NEW.status='reserved'
     AND NEW.replacement_count=OLD.replacement_count+1 AND NEW.variation_fingerprint<>OLD.variation_fingerprint THEN
     allowed := allowed || ARRAY['question_id','question_version','variation_fingerprint','question_snapshot','replacement_count','replacement_reason'];
    END IF;
   WHEN 'study_pa_lesson_visits' THEN
    allowed := ARRAY['returned_at','confirmed_at','failed_at'];
    IF (OLD.returned_at IS NOT NULL AND OLD.returned_at IS DISTINCT FROM NEW.returned_at)
     OR (OLD.confirmed_at IS NOT NULL AND OLD.confirmed_at IS DISTINCT FROM NEW.confirmed_at)
     OR (OLD.failed_at IS NOT NULL AND OLD.failed_at IS DISTINCT FROM NEW.failed_at) THEN
     RAISE EXCEPTION 'Immutable PA visit evidence' USING ERRCODE='23514';
    END IF;
   ELSE
    RAISE EXCEPTION 'Immutable PA history' USING ERRCODE='23514';
  END CASE;
  IF to_jsonb(NEW)-allowed IS DISTINCT FROM to_jsonb(OLD)-allowed THEN
   RAISE EXCEPTION 'Immutable PA binding' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='study_pa_preferences' THEN RETURN NEW; END IF;
 IF NEW.source_session_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM study_classroom_sessions s WHERE s.id=NEW.source_session_id
   AND s.user_id=NEW.user_id AND s.learner_id=NEW.learner_id
 ) THEN
  RAISE EXCEPTION 'PA classroom ownership mismatch' USING ERRCODE='23514';
 END IF;
 IF TG_TABLE_NAME IN ('study_pa_lesson_visits','study_pa_enrollments') THEN
  IF NOT EXISTS (
   SELECT 1 FROM study_classroom_attempts a WHERE a.id=NEW.source_attempt_id
    AND a.user_id=NEW.user_id AND a.session_id=NEW.source_session_id
    AND a.step_id='fraction-bottles:transfer'
  ) THEN
   RAISE EXCEPTION 'PA source attempt mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_pa_tasks' THEN
  IF NEW.status<>'reserved' OR NEW.replacement_count<>0 THEN
   RAISE EXCEPTION 'PA task must start reserved' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='study_pa_attempts' THEN
  IF NOT EXISTS (
   SELECT 1 FROM study_pa_tasks t WHERE t.id=NEW.task_id AND t.status='active'
    AND t.draft_revision=NEW.draft_revision AND t.user_id=NEW.user_id AND t.epoch=NEW.epoch FOR UPDATE
  ) OR (NEW.number>1 AND NOT EXISTS (
   SELECT 1 FROM study_pa_attempts a WHERE a.task_id=NEW.task_id AND a.number=NEW.number-1
  )) THEN
   RAISE EXCEPTION 'Invalid PA attempt sequence or task' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='study_pa_events' THEN
  -- Feedback can point to a classroom or short-practice attempt only in its own source.
  IF NEW.evidence_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM study_classroom_attempts a WHERE NEW.task_id IS NULL AND a.id=NEW.evidence_id
    AND a.session_id=NEW.source_session_id AND a.user_id=NEW.user_id
   UNION ALL
   SELECT 1 FROM study_pa_attempts a WHERE a.task_id=NEW.task_id AND a.id=NEW.evidence_id
    AND a.source_session_id=NEW.source_session_id AND a.user_id=NEW.user_id
  ) THEN
   RAISE EXCEPTION 'PA event evidence mismatch' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='study_pa_enrollments' THEN
  IF NOT EXISTS (
   SELECT 1 FROM study_pa_tasks t JOIN study_classroom_sessions s ON s.id=t.source_session_id
   WHERE t.id=NEW.task_id AND t.kind='followup' AND t.round=1 AND t.status='reserved'
    AND t.variation_fingerprint=NEW.reserved_fingerprint AND s.completed_at=NEW.completed_at
  ) THEN
   RAISE EXCEPTION 'PA enrollment requires a first reservation' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;

// Do not reference the mutable current epoch as a foreign key. Old evidence must
// survive a reset. Commands lock the preference row and check the epoch on write.
const owner = `
 user_id uuid NOT NULL, learner_id uuid NOT NULL, epoch integer NOT NULL CHECK(epoch>0),
 FOREIGN KEY(user_id,learner_id) REFERENCES study_pa_preferences(user_id,learner_id) ON DELETE CASCADE`;
const source = `FOREIGN KEY(source_session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE`;
const task = `FOREIGN KEY(task_id,user_id,source_session_id,epoch)
 REFERENCES study_pa_tasks(id,user_id,source_session_id,epoch) ON DELETE CASCADE`;
const optionalLinks = `
 source_session_id uuid, task_id uuid, visit_id uuid,
 CHECK((task_id IS NULL AND visit_id IS NULL) OR source_session_id IS NOT NULL),
 ${source}, ${task},
 FOREIGN KEY(visit_id,user_id,source_session_id,epoch)
 REFERENCES study_pa_lesson_visits(id,user_id,source_session_id,epoch) ON DELETE CASCADE`;

export const PA_SQL = `
CREATE TABLE study_pa_preferences (
 user_id uuid NOT NULL, learner_id uuid NOT NULL, PRIMARY KEY(user_id,learner_id),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 epoch integer NOT NULL DEFAULT 1 CHECK(epoch>0),
 followup_enabled boolean NOT NULL DEFAULT false,
 budget_date date, budget_minutes smallint CHECK(budget_minutes IN (5,10,15)),
 CHECK((budget_date IS NULL)=(budget_minutes IS NULL)),
 snoozed_date date, activity_cutoff timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE study_pa_tasks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${owner},
 source_session_id uuid NOT NULL, ${source},
 target_id text NOT NULL CHECK(target_id ~ '^[a-z][a-z0-9-]{0,79}$'),
 kind text NOT NULL, round smallint NOT NULL,
 CHECK((kind='today' AND round=0) OR (kind='followup' AND round IN (1,2))),
 question_id text NOT NULL CHECK(question_id ~ '^[a-z][a-z0-9-]{0,79}$'),
 question_version integer NOT NULL CHECK(question_version>0),
 variation_fingerprint text NOT NULL CHECK(variation_fingerprint ~ '^[a-f0-9]{64}$'),
 question_snapshot jsonb NOT NULL CHECK(jsonb_typeof(question_snapshot)='object'
  AND question_snapshot @> jsonb_build_object('id',question_id,'version',question_version,
      'targetId',target_id,'variationFingerprint',variation_fingerprint)),
 replacement_count integer NOT NULL DEFAULT 0 CHECK(replacement_count>=0),
 replacement_reason text CHECK(replacement_reason ~ '^[a-z_]{1,48}$'),
 CHECK((replacement_count=0)=(replacement_reason IS NULL)),
 available_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 CHECK(isfinite(available_at) AND isfinite(expires_at) AND available_at<expires_at),
 status text NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','active','completed','cancelled','expired')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 draft jsonb CHECK(jsonb_typeof(draft)='object'), draft_revision integer NOT NULL DEFAULT 0 CHECK(draft_revision>=0),
 help_level text NOT NULL DEFAULT 'unknown' CHECK(help_level IN ('I','P','E','unknown')),
 shown_at timestamptz, finished_at timestamptz,
 CHECK(shown_at IS NULL OR (shown_at>=available_at AND shown_at<expires_at)),
 CHECK(status NOT IN ('active','completed') OR shown_at IS NOT NULL),
 CHECK(status<>'reserved' OR shown_at IS NULL),
 CHECK(shown_at IS NOT NULL OR (draft IS NULL AND draft_revision=0)),
 CHECK((status IN ('completed','cancelled','expired'))=(finished_at IS NOT NULL)),
 CHECK(finished_at>=shown_at),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(source_session_id,target_id,kind,round), UNIQUE(id,user_id,source_session_id,epoch)
);
CREATE UNIQUE INDEX study_pa_reserved_math ON study_pa_tasks(learner_id,variation_fingerprint)
 WHERE status IN ('reserved','active');
CREATE UNIQUE INDEX study_pa_today ON study_pa_tasks(learner_id,target_id,((available_at AT TIME ZONE 'Asia/Shanghai')::date))
 WHERE kind='today';
CREATE INDEX study_pa_due ON study_pa_tasks(learner_id,epoch,status,available_at,id)
 WHERE status IN ('reserved','active');
CREATE INDEX study_pa_expiry ON study_pa_tasks(expires_at,id) WHERE status='reserved';
CREATE INDEX study_pa_seen ON study_pa_tasks(learner_id,variation_fingerprint,shown_at) WHERE shown_at IS NOT NULL;

CREATE TABLE study_pa_lesson_visits (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${owner},
 source_session_id uuid NOT NULL, ${source},
 source_attempt_id uuid NOT NULL REFERENCES study_classroom_attempts(id) ON DELETE CASCADE,
 draft_revision integer NOT NULL CHECK(draft_revision>0),
 variation_fingerprint text NOT NULL CHECK(variation_fingerprint ~ '^[a-f0-9]{64}$'),
 lesson_sha256 text NOT NULL CHECK(lesson_sha256 ~ '^[a-f0-9]{64}$'),
 lesson_fingerprints text[] NOT NULL CHECK(array_ndims(lesson_fingerprints)=1
  AND cardinality(lesson_fingerprints)=4 AND array_to_string(lesson_fingerprints,',') ~ '^[a-f0-9]{64}(,[a-f0-9]{64}){3}$'),
 issued_at timestamptz NOT NULL DEFAULT now(), returned_at timestamptz CHECK(returned_at>=issued_at),
 confirmed_at timestamptz CHECK(confirmed_at>=issued_at), failed_at timestamptz CHECK(failed_at>=issued_at),
 UNIQUE(id,user_id,source_session_id,epoch)
);
CREATE INDEX study_pa_help_history ON study_pa_lesson_visits(learner_id,variation_fingerprint,issued_at);
CREATE INDEX study_pa_lesson_math ON study_pa_lesson_visits USING gin(lesson_fingerprints);

CREATE TABLE study_pa_commands (
 ${owner}, client_request_id uuid NOT NULL, PRIMARY KEY(user_id,client_request_id),
 ${optionalLinks},
 action text NOT NULL CHECK(action ~ '^[a-z_]{1,48}$'),
 request_digest text NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE study_pa_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${owner},
 source_session_id uuid NOT NULL, task_id uuid NOT NULL, ${task},
 number integer NOT NULL CHECK(number>0), UNIQUE(task_id,number),
 draft_revision integer NOT NULL CHECK(draft_revision>=0),
 response jsonb NOT NULL CHECK(jsonb_typeof(response)='object'),
 grade jsonb NOT NULL CHECK(jsonb_typeof(grade)='object'),
 help_level text NOT NULL CHECK(help_level IN ('I','P','E','unknown')),
 adult_help text NOT NULL DEFAULT 'unknown' CHECK(adult_help IN ('none','access_only','math_hint','answer','unknown')),
 CHECK(help_level<>'I' OR adult_help IN ('none','access_only')),
 CHECK(adult_help<>'answer' OR help_level='E'),
 CHECK(adult_help<>'math_hint' OR help_level IN ('P','E')),
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE study_pa_events (
 ${owner}, event_id uuid NOT NULL DEFAULT gen_random_uuid(), PRIMARY KEY(user_id,event_id),
 ${optionalLinks},
 origin text NOT NULL CHECK(origin IN ('client','server')),
 kind text NOT NULL CHECK(kind ~ '^[a-z_]{1,48}$'),
 CHECK(origin='server' OR kind IN ('visible','click','enter','open_failed','return')),
 entry text CHECK(entry ~ '^[a-z_]{1,32}$'), version integer CHECK(version>0),
 result_code text CHECK(result_code ~ '^[a-z_]{1,48}$'),
 evidence_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX study_pa_event_history ON study_pa_events(learner_id,source_session_id,created_at,event_id);

CREATE TABLE study_pa_enrollments (
 ${owner}, source_session_id uuid NOT NULL, task_id uuid NOT NULL UNIQUE, ${task},
 source_attempt_id uuid NOT NULL REFERENCES study_classroom_attempts(id) ON DELETE CASCADE,
 reserved_fingerprint text NOT NULL CHECK(reserved_fingerprint ~ '^[a-f0-9]{64}$'),
 experiment_version text NOT NULL CHECK(length(experiment_version) BETWEEN 1 AND 80),
 cohort text NOT NULL CHECK(cohort IN ('control','treatment','unassigned')),
 reason_code text NOT NULL CHECK(reason_code IN ('first_incorrect','assisted_correct','help_unknown')),
 completed_at timestamptz NOT NULL, enrolled_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,experiment_version)
);
CREATE INDEX study_pa_pilot_window ON study_pa_enrollments(experiment_version,completed_at,cohort);
CREATE FUNCTION studyc_pa_guard() RETURNS trigger AS $$${PA_GUARD}$$ LANGUAGE plpgsql;
${PA_TABLES.map(table => `CREATE TRIGGER pa_guard BEFORE INSERT OR UPDATE ON ${table}
 FOR EACH ROW EXECUTE FUNCTION studyc_pa_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table}
 FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join("\n")}
`;
