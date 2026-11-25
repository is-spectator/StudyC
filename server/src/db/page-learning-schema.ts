export const PAGE_LEARNING_TABLES=['study_flashcard_favorites','study_plan_units','study_plan_unit_tasks'] as const;
export const PAGE_LEARNING_SQL=`
CREATE TABLE study_flashcard_favorites(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,study_set_id uuid NOT NULL,deck_id uuid NOT NULL,
 card_id uuid NOT NULL REFERENCES study_flashcards(id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,card_id),FOREIGN KEY(deck_id,user_id,study_set_id) REFERENCES study_flashcard_decks(id,user_id,study_set_id) ON DELETE CASCADE
);
CREATE INDEX study_flashcard_favorites_owner_set ON study_flashcard_favorites(user_id,study_set_id,created_at DESC,card_id DESC);
CREATE TRIGGER active_user_write BEFORE INSERT ON study_flashcard_favorites FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TABLE study_plan_units(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,study_set_id uuid NOT NULL,plan_id uuid NOT NULL,
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160 AND title=btrim(title)),position integer NOT NULL CHECK(position>=0),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),client_request_id uuid NOT NULL,creation_digest text NOT NULL CHECK(creation_digest~'^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,user_id,plan_id,study_set_id),UNIQUE(plan_id,position),UNIQUE(user_id,client_request_id),
 FOREIGN KEY(plan_id,user_id,study_set_id) REFERENCES study_plans(id,user_id,study_set_id) ON DELETE CASCADE
);
CREATE INDEX study_plan_units_owner_plan ON study_plan_units(user_id,study_set_id,plan_id,position,id);
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_plan_units FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
CREATE TABLE study_plan_unit_tasks(
 user_id uuid NOT NULL,study_set_id uuid NOT NULL,plan_id uuid NOT NULL,unit_id uuid NOT NULL,task_id uuid NOT NULL,
 position integer NOT NULL CHECK(position>=0),PRIMARY KEY(unit_id,task_id),UNIQUE(user_id,task_id),UNIQUE(unit_id,position),
 FOREIGN KEY(unit_id,user_id,plan_id,study_set_id) REFERENCES study_plan_units(id,user_id,plan_id,study_set_id) ON DELETE CASCADE,
 FOREIGN KEY(task_id,user_id) REFERENCES study_plan_tasks(id,user_id) ON DELETE CASCADE
);
CREATE TRIGGER active_user_write BEFORE INSERT OR UPDATE ON study_plan_unit_tasks FOR EACH ROW EXECUTE FUNCTION planplan_active_user_write();
`;
