import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import pg from 'pg';
import { openDb, type Db } from '../src/db/db.js';
import { migrate, SHARED_ACTIVE_USER_BODY } from '../src/db/migrations.js';

/** Synthetic identity contract only: no PlanPlan business tables or registration implementation. */
export async function sharedIdentity(db: Db): Promise<void> {
  await db.exec(`CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE request_rate_limits (
    key_hash text PRIMARY KEY CHECK (key_hash ~ '^[a-f0-9]{64}$'),
    hits timestamptz[] NOT NULL, expires_at timestamptz NOT NULL
  );
  CREATE INDEX request_rate_limits_expiry ON request_rate_limits(expires_at);
  CREATE FUNCTION planplan_active_user_write() RETURNS trigger AS $$${SHARED_ACTIVE_USER_BODY}$$ LANGUAGE plpgsql;`);
}

export async function openTestDb(options: { migrate?: boolean } = {}): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  let db: Db;
  let cleanup = async () => {};
  if (url) {
    const target = new URL(url);
    if (!['postgres:', 'postgresql:'].includes(target.protocol)
      || !/^[A-Za-z0-9_]+_test$/.test(decodeURIComponent(target.pathname.slice(1)))
      || [...target.searchParams.keys()].some(key => /^ssl/i.test(key))) {
      throw new Error('TEST_DATABASE_URL must target a dedicated *_test database without SSL overrides');
    }
    const caFile = process.env.PG_CA_FILE;
    if (!caFile || !isAbsolute(caFile)) throw new Error('PostgreSQL tests require an absolute PG_CA_FILE');
    const ssl = { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true as const };
    const schema = `studyc_test_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Client({ connectionString: url, ssl });
    await admin.connect();
    try { await admin.query(`CREATE SCHEMA ${schema}`); } finally { await admin.end(); }
    cleanup = async () => {
      const client = new pg.Client({ connectionString: url, ssl });
      await client.connect();
      try { await client.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await client.end(); }
    };
    try { db = await openDb(url, { schema, ssl, migrations: 'none' }); } catch (error) { await cleanup(); throw error; }
  } else db = await openDb('pglite://memory', { migrations: 'none' });
  const close = db.close.bind(db);
  let closed = false;
  db.close = async () => {
    if (closed) return;
    closed = true;
    try { await close(); } finally { await cleanup(); }
  };
  try {
    await sharedIdentity(db);
    if (options.migrate !== false) await migrate(db);
    return db;
  } catch (error) { await db.close(); throw error; }
}

/** Genuine historical-version fixtures must remove all newer additive schemas first. */
export async function dropAdditionsAfter(db: Db, version: number): Promise<void> {
  const {LEARNING_MIGRATIONS}=await import('../src/db/migrations.js');
  for(const migration of [...LEARNING_MIGRATIONS].reverse().filter(m=>m.version>version)){
    if(migration.version===42){
      const {ADAPTIVE_LESSON_GUARD}=await import('../src/db/lesson-preparations-schema.js');
      const {LEGACY_ADAPTIVE_MAINLINE}=await import('../src/db/knowledge-practices-schema.js');
      await db.exec(`DELETE FROM study_lesson_sessions WHERE path_version=3;
        ALTER TABLE study_lesson_sessions DROP CONSTRAINT adaptive_mainline;
        ALTER TABLE study_lesson_sessions DROP COLUMN practice_id;
        ALTER TABLE study_lesson_sessions DROP CONSTRAINT study_lesson_sessions_path_version_check;
        ALTER TABLE study_lesson_sessions ADD CONSTRAINT study_lesson_sessions_path_version_check CHECK(path_version IN(1,2));
        ALTER TABLE study_lesson_sessions ADD CONSTRAINT adaptive_mainline ${LEGACY_ADAPTIVE_MAINLINE};
        DROP INDEX lesson_one_open_course;DROP INDEX lesson_one_open_practice;
        CREATE UNIQUE INDEX lesson_one_open_course ON study_lesson_sessions(user_id,course_id) WHERE status IN('active','paused');
        CREATE OR REPLACE FUNCTION studyc_lesson_guard() RETURNS trigger AS $$${ADAPTIVE_LESSON_GUARD}$$ LANGUAGE plpgsql;`);
    }
    if(migration.version===40){
      await db.exec(`DROP TRIGGER classroom_learner_required ON study_classroom_sessions;
        ALTER TABLE study_learners DROP CONSTRAINT learner_profile_identity;
        ALTER TABLE study_classroom_sessions DROP CONSTRAINT classroom_learner_identity,DROP CONSTRAINT classroom_identity_card_presence;
        ALTER TABLE study_classroom_sessions ADD CONSTRAINT study_classroom_sessions_learner_id_user_id_fkey FOREIGN KEY(learner_id,user_id) REFERENCES study_learners(id,user_id) ON DELETE CASCADE;
        ALTER TABLE study_classroom_sessions ADD CONSTRAINT study_classroom_sessions_check CHECK((learner_id IS NULL)=(learner_card_version IS NULL));`);
    }

    if(migration.version===36){
      const {COURSE_GUARD}=await import('../src/db/courses-schema.js'),{LESSON_GUARD}=await import('../src/db/lesson-sessions-schema.js');
      await db.exec(`DELETE FROM study_lesson_preparations;
       ALTER TABLE study_courses DROP COLUMN purpose,DROP COLUMN preparation_id;
       ALTER TABLE study_lesson_sessions DROP CONSTRAINT adaptive_mainline,DROP CONSTRAINT adaptive_step_index,DROP CONSTRAINT adaptive_completion;
       ALTER TABLE study_lesson_sessions DROP COLUMN purpose,DROP COLUMN preparation_id,DROP COLUMN path_version,DROP COLUMN adaptation_snapshot,DROP COLUMN adaptation_sha256,DROP COLUMN child_choice,DROP COLUMN adult_availability;
       ALTER TABLE study_lesson_sessions ADD CONSTRAINT study_lesson_sessions_mainline_check CHECK(jsonb_typeof(mainline)='array' AND jsonb_array_length(mainline)=7);
       ALTER TABLE study_lesson_sessions ADD CONSTRAINT study_lesson_sessions_step_index_check CHECK(step_index BETWEEN 0 AND 7);
       ALTER TABLE study_lesson_sessions ADD CONSTRAINT study_lesson_sessions_check CHECK((status='completed' AND step_index=7 AND completed_at IS NOT NULL) OR (status<>'completed' AND step_index<7 AND completed_at IS NULL));
       ALTER TABLE study_lesson_commands DROP CONSTRAINT study_lesson_commands_action_check;
       ALTER TABLE study_lesson_commands ADD CONSTRAINT study_lesson_commands_action_check CHECK(action IN('start','submit','next','skip','pause','resume','request_help','ack_help'));
       ALTER TABLE study_lesson_agent_turns DROP CONSTRAINT study_lesson_agent_turns_step_index_check;
       ALTER TABLE study_lesson_agent_turns ADD CONSTRAINT study_lesson_agent_turns_step_index_check CHECK(step_index BETWEEN 0 AND 6);
       CREATE OR REPLACE FUNCTION studyc_course_guard() RETURNS trigger AS $$${COURSE_GUARD}$$ LANGUAGE plpgsql;
       CREATE OR REPLACE FUNCTION studyc_lesson_guard() RETURNS trigger AS $$${LESSON_GUARD}$$ LANGUAGE plpgsql;`);
    }
    if(migration.version===35){
      const {LETTA_GUARD}=await import('../src/db/letta-schema.js');
      await db.exec(`ALTER TABLE study_letta_submissions DROP COLUMN execution_kind, DROP COLUMN teaching_conversation_id, DROP COLUMN teaching_context_sha256;
        ALTER TABLE study_letta_submissions ALTER COLUMN conversation_id SET NOT NULL, ALTER COLUMN source_scope_sha256 SET NOT NULL;
        ALTER TABLE study_letta_runtimes ADD CONSTRAINT study_letta_runtimes_check CHECK(status<>'ready' OR external_agent_id IS NOT NULL);
        ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
        ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade','read_article'));
        CREATE OR REPLACE FUNCTION studyc_letta_guard() RETURNS trigger AS $$${LETTA_GUARD}$$ LANGUAGE plpgsql;`);
    }
    if(migration.version===33)await db.exec('ALTER TABLE study_courses DROP CONSTRAINT study_course_current_version;');
    if(migration.version===29)await db.exec('DROP TRIGGER studyc_material_index_queue ON study_material_versions;');
    if (migration.version === 18) await db.exec('ALTER TABLE study_mini_app_builds DROP CONSTRAINT mini_app_build_base;');
    if (migration.version === 16) await db.exec('DROP TRIGGER IF EXISTS studyc_material_version_capture ON study_materials; DROP FUNCTION IF EXISTS studyc_capture_material_version();');
    for(const table of [...migration.tables].reverse())await db.exec(`DROP TABLE ${table}`);
    if (migration.version === 16) await db.exec('DROP FUNCTION IF EXISTS studyc_material_version_immutable();');
    if (migration.version === 18) await db.exec(`DROP FUNCTION studyc_mini_app_owner(); DROP FUNCTION studyc_mini_app_immutable();
      ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
      ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note'));`);
    if (migration.version === 19) await db.exec(`DROP FUNCTION studyc_assignment_submission_owner(); DROP FUNCTION studyc_assignment_submission_immutable();
      ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
      ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app'));`);
    if (migration.version === 20) await db.exec('DROP FUNCTION studyc_match_session_owner(); DROP FUNCTION studyc_match_session_immutable(); DROP FUNCTION studyc_match_action_immutable();');
    if (migration.version === 21) await db.exec(`DROP FUNCTION studyc_reading_build_owner(); DROP FUNCTION studyc_reading_build_immutable();
      ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
      ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade'));`);
    if(migration.version===22)await db.exec('DROP FUNCTION studyc_slim_plan_owner(); DROP FUNCTION studyc_slim_plan_immutable();');
    if(migration.version===23)await db.exec('DROP FUNCTION studyc_ai_call_guard();');
    if(migration.version===24)await db.exec('DROP FUNCTION studyc_profile_history_immutable();');
    if(migration.version===25)await db.exec('DROP FUNCTION studyc_letta_guard();');
    if(migration.version===26)await db.exec('DROP FUNCTION studyc_letta_gateway_guard();');
    if(migration.version===31)await db.exec('DROP FUNCTION studyc_slim_metrics_guard();');
    if(migration.version===32)await db.exec('DROP FUNCTION studyc_learner_guard();');
    if(migration.version===33)await db.exec('DROP FUNCTION studyc_course_guard();');
    if(migration.version===34)await db.exec('DROP FUNCTION studyc_lesson_guard();');
    if(migration.version===35)await db.exec('DROP FUNCTION studyc_teaching_guard();');
    if(migration.version===36)await db.exec('DROP FUNCTION studyc_preparation_guard();');
    if(migration.version===37)await db.exec('DROP FUNCTION studyc_classroom_guard();');
    if(migration.version===38)await db.exec('DROP FUNCTION studyc_classroom_ai_guard();');
    if(migration.version===40)await db.exec('DROP FUNCTION studyc_learner_identity_guard();');
    if(migration.version===41)await db.exec('DROP FUNCTION studyc_knowledge_evaluation_guard();');
    if(migration.version===42)await db.exec('DROP FUNCTION studyc_knowledge_practice_guard();');
    if(migration.version===43)await db.exec('DROP FUNCTION studyc_curriculum_knowledge_guard();');
    if (migration.name === 'studyc_pa') await db.exec('DROP FUNCTION studyc_pa_guard();');
    if(migration.version===44)await db.exec('DROP FUNCTION studyc_course_context_guard();');
    if(migration.version===39)await db.exec('DROP FUNCTION studyc_knowledge_status_guard();');
    if(migration.version===30)await db.exec('DROP FUNCTION studyc_chapter_guard();');
    if(migration.version===29)await db.exec('DROP FUNCTION studyc_material_index_guard(); DROP FUNCTION studyc_queue_material_index();');
    if(migration.version===28)await db.exec('DROP FUNCTION studyc_memory_reset_guard();');
    if(migration.version===27)await db.exec('DROP FUNCTION studyc_letta_chat_guard();');
    await db.query('DELETE FROM studyc_schema_migrations WHERE version=$1',[migration.version]);
  }
}
