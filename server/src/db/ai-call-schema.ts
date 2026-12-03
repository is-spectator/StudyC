export const AI_CALL_TABLES = [
  "study_ai_call_budget",
  "study_ai_calls",
] as const;
export const AI_CALL_GUARD = `
BEGIN
 IF TG_OP='UPDATE' AND (NEW.id,NEW.job_id,NEW.attempt_id,NEW.user_id,NEW.study_set_id,NEW.stage_key,NEW.request_sha256,NEW.purpose,NEW.provider,NEW.model,NEW.price_version,NEW.currency,NEW.input_limit,NEW.output_limit,NEW.reserved_tokens,NEW.reserved_cny_micros,NEW.budget_day,NEW.created_at)
 IS DISTINCT FROM (OLD.id,OLD.job_id,OLD.attempt_id,OLD.user_id,OLD.study_set_id,OLD.stage_key,OLD.request_sha256,OLD.purpose,OLD.provider,OLD.model,OLD.price_version,OLD.currency,OLD.input_limit,OLD.output_limit,OLD.reserved_tokens,OLD.reserved_cny_micros,OLD.budget_day,OLD.created_at) THEN
  RAISE EXCEPTION 'AI call identity is immutable' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id
  WHERE a.id=NEW.attempt_id AND j.id=NEW.job_id AND a.user_id=NEW.user_id AND j.user_id=NEW.user_id AND j.study_set_id=NEW.study_set_id) THEN
  RAISE EXCEPTION 'AI call ownership mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
`;
export const AI_CALL_SQL = `
CREATE TABLE study_ai_call_budget(
 day date PRIMARY KEY,calls bigint NOT NULL CHECK(calls>=0),tokens bigint NOT NULL CHECK(tokens>=0),cny_micros bigint NOT NULL CHECK(cny_micros>=0)
);
CREATE TABLE study_ai_calls(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 job_id uuid NOT NULL,attempt_id uuid NOT NULL REFERENCES study_generation_attempts(id) ON DELETE CASCADE,study_set_id uuid NOT NULL,
 stage_key text NOT NULL CHECK(stage_key ~ '^[a-zA-Z0-9:._/-]{1,160}$'),request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 purpose text NOT NULL CHECK(purpose IN('answer','outline','compaction','memory','chapter_summary')),
 provider text NOT NULL CHECK(provider IN('openrouter','bailian')),model text NOT NULL,price_version text,currency text CHECK(currency='CNY'),
 input_limit integer NOT NULL CHECK(input_limit>0),output_limit integer NOT NULL CHECK(output_limit>0),
 reserved_tokens bigint NOT NULL CHECK(reserved_tokens>0),reserved_cny_micros bigint NOT NULL CHECK(reserved_cny_micros>=0),
 accounted_tokens bigint NOT NULL CHECK(accounted_tokens>=0),accounted_cny_micros bigint NOT NULL CHECK(accounted_cny_micros>=0),accounted_calls integer NOT NULL CHECK(accounted_calls IN(0,1)),
 status text NOT NULL CHECK(status IN('reserved','sending','reported','unknown','not_sent')),budget_day date NOT NULL,
 input_tokens bigint,output_tokens bigint,total_tokens bigint,estimated_cny_micros bigint,reported_cost_credits text,provider_request_id text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(attempt_id,stage_key),FOREIGN KEY(job_id,user_id) REFERENCES study_generation_jobs(id,user_id) ON DELETE CASCADE,
 CHECK(input_tokens IS NULL OR input_tokens>=0),CHECK(output_tokens IS NULL OR output_tokens>=0),CHECK(total_tokens IS NULL OR total_tokens>=0),
 CHECK(status<>'reported' OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND total_tokens=input_tokens+output_tokens))
);
CREATE INDEX study_ai_calls_user_day ON study_ai_calls(user_id,budget_day);
CREATE FUNCTION studyc_ai_call_guard() RETURNS trigger AS $$${AI_CALL_GUARD}$$ LANGUAGE plpgsql;
CREATE TRIGGER identity_guard BEFORE INSERT OR UPDATE ON study_ai_calls FOR EACH ROW EXECUTE FUNCTION studyc_ai_call_guard();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_ai_calls FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
