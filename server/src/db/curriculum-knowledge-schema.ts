export const CURRICULUM_KNOWLEDGE_TABLES = ['study_material_knowledge','study_material_classrooms','study_curriculum_outbox','study_curriculum_outbox_receipts'] as const;
export const CURRICULUM_KNOWLEDGE_GUARD = `
BEGIN
 IF TG_OP='UPDATE' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'Curriculum knowledge history is immutable' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME IN('study_material_knowledge','study_material_classrooms') THEN
  IF NOT EXISTS(SELECT 1 FROM study_material_versions v WHERE v.material_id=NEW.material_id AND v.version=NEW.material_version AND v.user_id=NEW.user_id AND v.study_set_id=NEW.study_set_id) THEN
   RAISE EXCEPTION 'Material knowledge source ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_material_classrooms' THEN
  IF NOT EXISTS(SELECT 1 FROM study_classroom_sessions s WHERE s.id=NEW.session_id AND s.user_id=NEW.user_id AND s.learner_id=NEW.learner_id AND s.course_id='material-'||NEW.id::text) THEN
   RAISE EXCEPTION 'Material classroom ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_curriculum_outbox' THEN
  IF NOT EXISTS(SELECT 1 FROM study_classroom_sessions s WHERE s.id=NEW.session_id AND s.user_id=NEW.user_id AND s.learner_id=NEW.learner_id AND s.version=NEW.session_version) THEN
   RAISE EXCEPTION 'Curriculum notification ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_TABLE_NAME='study_curriculum_outbox_receipts' THEN
  IF NOT EXISTS(SELECT 1 FROM study_curriculum_outbox o JOIN study_knowledge_evaluations e ON e.id=NEW.evaluation_id
  WHERE o.id=NEW.outbox_id AND o.user_id=NEW.user_id AND o.learner_id=NEW.learner_id AND e.user_id=NEW.user_id AND e.learner_id=NEW.learner_id AND e.policy_version=NEW.policy_version) THEN
   RAISE EXCEPTION 'Curriculum receipt ownership mismatch' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;`;
export const CURRICULUM_KNOWLEDGE_SQL = `
CREATE TABLE study_material_knowledge(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,study_set_id uuid NOT NULL,material_id uuid NOT NULL,material_version integer NOT NULL,
 source_sha256 text NOT NULL CHECK(source_sha256~'^[a-f0-9]{64}$'),rule_version text NOT NULL,links jsonb NOT NULL CHECK(jsonb_typeof(links)='array'),links_sha256 text NOT NULL CHECK(links_sha256~'^[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(material_id,material_version) REFERENCES study_material_versions(material_id,version) ON DELETE CASCADE,
 FOREIGN KEY(study_set_id,user_id) REFERENCES study_sets(id,user_id) ON DELETE CASCADE,
 UNIQUE(material_id,material_version,rule_version),UNIQUE(id,user_id,study_set_id,material_id,material_version)
);
CREATE TABLE study_material_classrooms(
 id uuid PRIMARY KEY,user_id uuid NOT NULL,study_set_id uuid NOT NULL,material_id uuid NOT NULL,material_version integer NOT NULL,learner_id uuid NOT NULL,association_id uuid NOT NULL,
 source_sha256 text NOT NULL CHECK(source_sha256~'^[a-f0-9]{64}$'),rule_version text NOT NULL,template_id text NOT NULL CHECK(template_id IN('compare-quantities-v1','compose-five-v1','add-within-five-v1','solid-shapes-v1')),
 session_id uuid NOT NULL UNIQUE,client_request_id uuid NOT NULL,request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(association_id,user_id,study_set_id,material_id,material_version) REFERENCES study_material_knowledge(id,user_id,study_set_id,material_id,material_version) ON DELETE CASCADE,
 FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,UNIQUE(user_id,client_request_id)
);
CREATE TABLE study_curriculum_outbox(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,learner_id uuid NOT NULL,session_id uuid NOT NULL,session_version integer NOT NULL CHECK(session_version>0),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(session_id,user_id) REFERENCES study_classroom_sessions(id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(learner_id,user_id) REFERENCES study_learner_identities(id,user_id) ON DELETE CASCADE,UNIQUE(session_id,session_version)
);
CREATE TABLE study_curriculum_outbox_receipts(
 outbox_id uuid NOT NULL REFERENCES study_curriculum_outbox(id) ON DELETE CASCADE,policy_version text NOT NULL,user_id uuid NOT NULL,learner_id uuid NOT NULL,evaluation_id uuid NOT NULL,processed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(outbox_id,policy_version),
 FOREIGN KEY(evaluation_id,user_id,learner_id) REFERENCES study_knowledge_evaluations(id,user_id,learner_id) ON DELETE CASCADE
);
CREATE FUNCTION studyc_curriculum_knowledge_guard() RETURNS trigger AS $$${CURRICULUM_KNOWLEDGE_GUARD}$$ LANGUAGE plpgsql;
${CURRICULUM_KNOWLEDGE_TABLES.map(t=>`CREATE TRIGGER curriculum_knowledge_guard BEFORE INSERT OR UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION studyc_curriculum_knowledge_guard();
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();`).join('\n')}
INSERT INTO study_curriculum_outbox(user_id,learner_id,session_id,session_version)
SELECT s.user_id,s.learner_id,s.id,s.version FROM study_classroom_sessions s JOIN users u ON u.id=s.user_id WHERE s.learner_id IS NOT NULL AND u.deleted_at IS NULL
ON CONFLICT DO NOTHING;
`;
