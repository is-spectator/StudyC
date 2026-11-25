export const ASSIGNMENT_TABLES = ['study_assignment_submissions'] as const;
export const ASSIGNMENT_OWNER_BODY = `
DECLARE assignment_record record; job_record record; maximum integer;
BEGIN
  SELECT * INTO assignment_record FROM study_experiences WHERE id=NEW.assignment_id FOR SHARE;
  IF NOT FOUND OR assignment_record.user_id IS DISTINCT FROM NEW.user_id OR assignment_record.study_set_id IS DISTINCT FROM NEW.study_set_id OR assignment_record.kind <> 'assignment' OR assignment_record.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Assignment submission ownership mismatch' USING ERRCODE = '23514';
  END IF;
  IF assignment_record.version IS DISTINCT FROM NEW.assignment_version OR assignment_record.title IS DISTINCT FROM NEW.title OR assignment_record.data->>'submission' IS DISTINCT FROM NEW.body THEN
    RAISE EXCEPTION 'Assignment submission must freeze the saved version' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO job_record FROM study_generation_jobs WHERE id=NEW.job_id FOR SHARE;
  IF NOT FOUND OR job_record.user_id IS DISTINCT FROM NEW.user_id OR job_record.study_set_id IS DISTINCT FROM NEW.study_set_id OR job_record.kind <> 'assignment_grade'
    OR job_record.input_snapshot->'config'->>'submission' IS DISTINCT FROM NEW.body OR job_record.input_snapshot->'config'->'rubric' IS DISTINCT FROM NEW.rubric THEN
    RAISE EXCEPTION 'Assignment grading snapshot mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT sum((item->>'maxPoints')::integer) INTO maximum FROM jsonb_array_elements(NEW.rubric) item;
  IF maximum IS DISTINCT FROM NEW.max_score THEN RAISE EXCEPTION 'Assignment maximum score mismatch' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
`;
export const ASSIGNMENT_IMMUTABLE_BODY = `
BEGIN
  RAISE EXCEPTION 'Formal assignment submissions are immutable' USING ERRCODE = '23514';
END;
`;
export const ASSIGNMENT_SQL = `
ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade'));
CREATE TABLE study_assignment_submissions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,study_set_id uuid NOT NULL,
 assignment_id uuid NOT NULL REFERENCES study_experiences(id) ON DELETE CASCADE,
 assignment_version integer NOT NULL CHECK(assignment_version>0),title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160),
 body text NOT NULL CHECK(char_length(btrim(body))>0 AND octet_length(body)<=32768),
 rubric jsonb NOT NULL CHECK(jsonb_typeof(rubric)='array' AND jsonb_array_length(rubric) BETWEEN 1 AND 10 AND octet_length(rubric::text)<=16384),
 max_score integer NOT NULL CHECK(max_score BETWEEN 1 AND 1000),job_id uuid NOT NULL,
 client_request_id uuid NOT NULL,creation_digest text NOT NULL CHECK(creation_digest~'^[a-f0-9]{64}$'),submitted_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 UNIQUE(user_id,client_request_id),UNIQUE(user_id,job_id)
);
CREATE INDEX assignment_submissions_owner ON study_assignment_submissions(user_id,study_set_id,assignment_id,submitted_at DESC,id DESC);
CREATE FUNCTION studyc_assignment_submission_owner() RETURNS trigger AS $$${ASSIGNMENT_OWNER_BODY}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_assignment_submission_immutable() RETURNS trigger AS $$${ASSIGNMENT_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER assignment_submission_owner BEFORE INSERT ON study_assignment_submissions FOR EACH ROW EXECUTE FUNCTION studyc_assignment_submission_owner();
CREATE TRIGGER immutable_assignment_submission BEFORE UPDATE ON study_assignment_submissions FOR EACH ROW EXECUTE FUNCTION studyc_assignment_submission_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_assignment_submissions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
