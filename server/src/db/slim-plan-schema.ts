export const SLIM_PLAN_TABLES = ["study_slim_plans"] as const;
export const SLIM_PLAN_OWNER_BODY = `
DECLARE j record; p record; valid_count integer;
BEGIN
 SELECT * INTO j FROM study_generation_jobs WHERE id=NEW.job_id;
 IF NOT FOUND OR j.user_id IS DISTINCT FROM NEW.user_id OR j.study_set_id IS DISTINCT FROM NEW.study_set_id OR j.kind<>'study_outline' OR (j.input_snapshot->'config'->>'pointCount')::integer IS DISTINCT FROM NEW.days OR j.input_snapshot->'config'->>'learningGoal' IS DISTINCT FROM NEW.goal THEN
  RAISE EXCEPTION 'Slim plan job ownership mismatch' USING ERRCODE='23514';
 END IF;
 IF NEW.plan_id IS NOT NULL THEN
  SELECT * INTO p FROM study_plans WHERE id=NEW.plan_id;
  IF NOT FOUND OR j.status<>'succeeded' OR p.user_id IS DISTINCT FROM NEW.user_id OR p.study_set_id IS DISTINCT FROM NEW.study_set_id THEN RAISE EXCEPTION 'Slim plan ownership mismatch' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO valid_count FROM study_plan_tasks WHERE id=ANY(NEW.task_ids) AND plan_id=NEW.plan_id AND user_id=NEW.user_id AND study_set_id=NEW.study_set_id;
  IF cardinality(NEW.task_ids)<>NEW.days OR valid_count<>NEW.days THEN RAISE EXCEPTION 'Slim plan tasks mismatch' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;`;
export const SLIM_PLAN_IMMUTABLE_BODY = `
BEGIN
 IF NEW.job_id IS DISTINCT FROM OLD.job_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.study_set_id IS DISTINCT FROM OLD.study_set_id OR NEW.days IS DISTINCT FROM OLD.days OR NEW.daily_minutes IS DISTINCT FROM OLD.daily_minutes OR NEW.start_date IS DISTINCT FROM OLD.start_date OR NEW.goal IS DISTINCT FROM OLD.goal OR NEW.request_digest IS DISTINCT FROM OLD.request_digest OR NEW.created_at IS DISTINCT FROM OLD.created_at OR OLD.plan_id IS NOT NULL OR NEW.plan_id IS NULL THEN
 RAISE EXCEPTION 'Slim plan input is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;`;
export const SLIM_PLAN_SQL = `
CREATE TABLE study_slim_plans(
 job_id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,
 days integer NOT NULL CHECK(days BETWEEN 1 AND 7),daily_minutes integer NOT NULL CHECK(daily_minutes IN(15,30,45,60)),
 start_date date NOT NULL,goal text NOT NULL CHECK(char_length(goal)<=1000),request_digest text NOT NULL CHECK(request_digest~'^[0-9a-f]{64}$'),
 plan_id uuid UNIQUE REFERENCES study_plans(id) ON DELETE CASCADE,task_ids uuid[],created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((plan_id IS NULL AND task_ids IS NULL) OR (plan_id IS NOT NULL AND task_ids IS NOT NULL)),
 FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE
);
CREATE INDEX slim_plans_owner ON study_slim_plans(user_id,study_set_id,created_at DESC,job_id DESC);
CREATE FUNCTION studyc_slim_plan_owner() RETURNS trigger AS $$${SLIM_PLAN_OWNER_BODY}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_slim_plan_immutable() RETURNS trigger AS $$${SLIM_PLAN_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER slim_plan_owner BEFORE INSERT OR UPDATE ON study_slim_plans FOR EACH ROW EXECUTE FUNCTION studyc_slim_plan_owner();
CREATE TRIGGER immutable_slim_plan BEFORE UPDATE ON study_slim_plans FOR EACH ROW EXECUTE FUNCTION studyc_slim_plan_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_slim_plans FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
