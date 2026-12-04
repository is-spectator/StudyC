export const KNOWLEDGE_EVALUATION_TABLES = [
  "study_knowledge_evaluations", "study_knowledge_projections",
  "study_knowledge_outbox_receipts", "study_knowledge_rebuild_failures",
] as const;

export const KNOWLEDGE_EVALUATION_GUARD = `
BEGIN
 IF TG_TABLE_NAME IN('study_knowledge_evaluations','study_knowledge_outbox_receipts') AND TG_OP='UPDATE' AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Knowledge evaluation history is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_TABLE_NAME='study_knowledge_projections' THEN
  IF (TG_OP='INSERT' AND NEW.revision<>1) OR (TG_OP='UPDATE' AND (
   NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.learner_id IS DISTINCT FROM OLD.learner_id OR NEW.revision<>OLD.revision+1
  )) THEN
   RAISE EXCEPTION 'Knowledge projection identity and revision mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_knowledge_outbox_receipts' THEN
  IF NOT EXISTS(
   SELECT 1 FROM study_lesson_outbox o JOIN study_knowledge_evaluations e ON e.id=NEW.evaluation_id
   WHERE o.id=NEW.outbox_id AND o.user_id=NEW.user_id AND o.learner_id=NEW.learner_id
    AND e.user_id=NEW.user_id AND e.learner_id=NEW.learner_id AND e.policy_version=NEW.policy_version
  ) THEN
   RAISE EXCEPTION 'Knowledge receipt ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;

// The original lesson outbox and parent markings stay append-only. Consumption
// is recorded separately, so a failed rebuild can never roll back an answer.
export const KNOWLEDGE_EVALUATION_SQL = `
CREATE TABLE study_knowledge_evaluations(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,learner_id uuid NOT NULL,
 policy_version text NOT NULL,standard_version text NOT NULL,
 source_digest text NOT NULL CHECK(source_digest~'^[a-f0-9]{64}$'),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='array'),
 entries jsonb NOT NULL CHECK(jsonb_typeof(entries)='array'),
 excluded_attempts integer NOT NULL CHECK(excluded_attempts>=0),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,
 UNIQUE(learner_id,policy_version,source_digest),UNIQUE(id,user_id,learner_id)
);
CREATE TABLE study_knowledge_projections(
 learner_id uuid PRIMARY KEY,user_id uuid NOT NULL UNIQUE,evaluation_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(evaluation_id,user_id,learner_id) REFERENCES study_knowledge_evaluations(id,user_id,learner_id) ON DELETE CASCADE
);
CREATE TABLE study_knowledge_outbox_receipts(
 outbox_id uuid NOT NULL REFERENCES study_lesson_outbox(id) ON DELETE CASCADE,
 policy_version text NOT NULL,user_id uuid NOT NULL,learner_id uuid NOT NULL,evaluation_id uuid NOT NULL,
 processed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(outbox_id,policy_version),
 FOREIGN KEY(evaluation_id,user_id,learner_id) REFERENCES study_knowledge_evaluations(id,user_id,learner_id) ON DELETE CASCADE
);
CREATE TABLE study_knowledge_rebuild_failures(
 learner_id uuid PRIMARY KEY,user_id uuid NOT NULL,attempts integer NOT NULL CHECK(attempts>0),
 next_attempt_at timestamptz NOT NULL,error_code text NOT NULL CHECK(error_code='rebuild_failed'),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE
);
${KNOWLEDGE_EVALUATION_TABLES.map(table => `CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join("\n")}
CREATE FUNCTION studyc_knowledge_evaluation_guard() RETURNS trigger AS $$${KNOWLEDGE_EVALUATION_GUARD}$$ LANGUAGE plpgsql;
${KNOWLEDGE_EVALUATION_TABLES.slice(0, 3).map(table => `CREATE TRIGGER knowledge_evaluation_guard BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION studyc_knowledge_evaluation_guard();`).join("\n")}
`;
