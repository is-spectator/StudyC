export const MATCH_SESSIONS_TABLES = ['study_match_sessions','study_match_actions'] as const;
export const MATCH_SESSION_OWNER_BODY = `
DECLARE game_record record; session_record record;
BEGIN
  SELECT * INTO game_record FROM study_experiences WHERE id=NEW.game_id FOR SHARE;
  IF NOT FOUND OR game_record.user_id IS DISTINCT FROM NEW.user_id OR game_record.study_set_id IS DISTINCT FROM NEW.study_set_id OR game_record.kind <> 'game' OR game_record.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Match game ownership mismatch' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'study_match_sessions' THEN
    IF NEW.version<>1 OR NEW.status<>'ready' OR NEW.clicks<>0 OR NEW.attempts<>0 OR cardinality(NEW.matched_pair_indexes)<>0 OR NEW.selected_card_id IS NOT NULL OR NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL OR NEW.last_outcome IS NOT NULL THEN
      RAISE EXCEPTION 'Match sessions must start with no played actions' USING ERRCODE = '23514';
    END IF;
    IF game_record.version IS DISTINCT FROM NEW.game_version OR game_record.title IS DISTINCT FROM NEW.title OR game_record.data->>'mode' <> 'matching' OR game_record.data->'pairs' IS DISTINCT FROM NEW.pairs THEN
      RAISE EXCEPTION 'Match session must freeze the saved game version' USING ERRCODE = '23514';
    END IF;
    IF (SELECT count(DISTINCT card->>'id') FROM jsonb_array_elements(NEW.deck) card) <> NEW.pair_count*2
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.deck) card WHERE jsonb_typeof(card)<>'object' OR NOT (card ?& ARRAY['id','pairIndex','side','text']) OR (SELECT count(*) FROM jsonb_object_keys(card))<>4
        OR jsonb_typeof(card->'id') IS DISTINCT FROM 'string' OR coalesce(card->>'id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR jsonb_typeof(card->'pairIndex') IS DISTINCT FROM 'number' OR coalesce(card->>'pairIndex','') !~ '^[0-9]+$'
        OR (card->>'pairIndex')::integer NOT BETWEEN 0 AND NEW.pair_count-1 OR coalesce(card->>'side','') NOT IN ('term','definition') OR jsonb_typeof(card->'text') IS DISTINCT FROM 'string'
        OR card->>'text' IS DISTINCT FROM NEW.pairs->((card->>'pairIndex')::integer)->>(card->>'side'))
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.deck) card GROUP BY card->>'pairIndex',card->>'side' HAVING count(*)<>1) THEN
      RAISE EXCEPTION 'Match deck must contain exactly the saved pairs' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO session_record FROM study_match_sessions WHERE id=NEW.session_id AND user_id=NEW.user_id AND study_set_id=NEW.study_set_id AND game_id=NEW.game_id FOR SHARE;
    IF NOT FOUND OR session_record.version IS DISTINCT FROM NEW.applied_version OR session_record.last_outcome IS DISTINCT FROM NEW.outcome THEN
      RAISE EXCEPTION 'Match action must record its applied server state' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
`;
export const MATCH_SESSION_IMMUTABLE_BODY = `
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.study_set_id IS DISTINCT FROM OLD.study_set_id OR NEW.game_id IS DISTINCT FROM OLD.game_id
    OR NEW.game_version IS DISTINCT FROM OLD.game_version OR NEW.title IS DISTINCT FROM OLD.title OR NEW.pairs IS DISTINCT FROM OLD.pairs OR NEW.deck IS DISTINCT FROM OLD.deck
    OR NEW.pair_count IS DISTINCT FROM OLD.pair_count OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id OR NEW.creation_digest IS DISTINCT FROM OLD.creation_digest
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'Initial Match session snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.version<>OLD.version+1 OR NEW.clicks<>OLD.clicks+1 OR NEW.attempts<OLD.attempts OR NEW.attempts>OLD.attempts+1
    OR NOT NEW.matched_pair_indexes @> OLD.matched_pair_indexes OR cardinality(NEW.matched_pair_indexes)>cardinality(OLD.matched_pair_indexes)+1
    OR OLD.finished_at IS NOT NULL OR OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'Match state must advance one server click' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
`;
export const MATCH_ACTION_IMMUTABLE_BODY = `
BEGIN
  RAISE EXCEPTION 'Match action receipts are immutable' USING ERRCODE = '23514';
END;
`;
export const MATCH_SESSIONS_SQL = `
CREATE TABLE study_match_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,study_set_id uuid NOT NULL,game_id uuid NOT NULL REFERENCES study_experiences(id) ON DELETE CASCADE,
 game_version integer NOT NULL CHECK(game_version>0),title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160),
 pairs jsonb NOT NULL CHECK(jsonb_typeof(pairs)='array' AND octet_length(pairs::text)<=262144),
 deck jsonb NOT NULL CHECK(jsonb_typeof(deck)='array' AND octet_length(deck::text)<=524288),
 pair_count integer NOT NULL CHECK(pair_count BETWEEN 2 AND 40 AND pair_count=jsonb_array_length(pairs) AND pair_count*2=jsonb_array_length(deck)),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),status text NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','playing','completed')),
 selected_card_id uuid,matched_pair_indexes integer[] NOT NULL DEFAULT '{}',attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),clicks integer NOT NULL DEFAULT 0 CHECK(clicks>=0),
 last_outcome jsonb,started_at timestamptz,finished_at timestamptz,
 client_request_id uuid NOT NULL,creation_digest text NOT NULL CHECK(creation_digest~'^[a-f0-9]{64}$'),created_at timestamptz NOT NULL,expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 UNIQUE(id,user_id,study_set_id,game_id),UNIQUE(user_id,client_request_id),
 CHECK(cardinality(matched_pair_indexes)<=pair_count AND cardinality(matched_pair_indexes)<=attempts),
 CHECK(clicks=attempts*2+CASE WHEN selected_card_id IS NULL THEN 0 ELSE 1 END),
 CHECK((status='ready')=(started_at IS NULL) AND (status='completed')=(finished_at IS NOT NULL)),
 CHECK((status='completed')=(cardinality(matched_pair_indexes)=pair_count) AND (finished_at IS NULL OR finished_at>=started_at)),
 CHECK(status<>'completed' OR selected_card_id IS NULL)
);
CREATE INDEX match_sessions_owner ON study_match_sessions(user_id,study_set_id,game_id,created_at DESC,id DESC);
CREATE TABLE study_match_actions (
 user_id uuid NOT NULL,study_set_id uuid NOT NULL,game_id uuid NOT NULL,session_id uuid NOT NULL,client_request_id uuid NOT NULL,
 expected_version integer NOT NULL CHECK(expected_version>0),card_id uuid NOT NULL,applied_version integer NOT NULL CHECK(applied_version=expected_version+1),
 request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),outcome jsonb NOT NULL CHECK(jsonb_typeof(outcome)='object'),created_at timestamptz NOT NULL,
 PRIMARY KEY(user_id,client_request_id),FOREIGN KEY(session_id,user_id,study_set_id,game_id) REFERENCES study_match_sessions(id,user_id,study_set_id,game_id) ON DELETE CASCADE
);
CREATE INDEX match_actions_session ON study_match_actions(session_id,applied_version);
CREATE FUNCTION studyc_match_session_owner() RETURNS trigger AS $$${MATCH_SESSION_OWNER_BODY}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_match_session_immutable() RETURNS trigger AS $$${MATCH_SESSION_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE FUNCTION studyc_match_action_immutable() RETURNS trigger AS $$${MATCH_ACTION_IMMUTABLE_BODY}$$ LANGUAGE plpgsql;
CREATE TRIGGER match_session_owner BEFORE INSERT ON study_match_sessions FOR EACH ROW EXECUTE FUNCTION studyc_match_session_owner();
CREATE TRIGGER immutable_match_snapshot BEFORE UPDATE ON study_match_sessions FOR EACH ROW EXECUTE FUNCTION studyc_match_session_immutable();
CREATE TRIGGER match_action_owner BEFORE INSERT ON study_match_actions FOR EACH ROW EXECUTE FUNCTION studyc_match_session_owner();
CREATE TRIGGER immutable_match_receipt BEFORE UPDATE ON study_match_actions FOR EACH ROW EXECUTE FUNCTION studyc_match_action_immutable();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_match_sessions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TRIGGER active_user_write BEFORE INSERT ON study_match_actions FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
