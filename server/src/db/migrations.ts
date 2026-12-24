import { PA_TABLES, PA_SQL, PA_GUARD } from './pa-schema.js';
import {CLASSROOM_AI_TABLES,CLASSROOM_AI_SQL,CLASSROOM_AI_GUARD} from './classroom-ai-schema.js';
import {COURSE_CONTEXT_TABLES,COURSE_CONTEXT_SQL,COURSE_CONTEXT_GUARD} from './course-context-schema.js';
import {CLASSROOM_TABLES,CLASSROOM_SQL,CLASSROOM_GUARD} from './course-classrooms-schema.js';
import {METRICS_SQL,METRICS_TABLES,METRICS_GUARD} from './slim-metrics-schema.js';
import {CHAPTER_SQL,CHAPTER_TABLES,CHAPTER_GUARD} from './chapter-plan-schema.js';
import {MATERIAL_INDEX_SQL,MATERIAL_INDEX_TABLES,MATERIAL_INDEX_GUARD,MATERIAL_INDEX_QUEUE} from './material-index-schema.js';
import { MEMORY_CONTROL_SQL,MEMORY_CONTROL_TABLES,MEMORY_CONTROL_GUARD } from './memory-control-schema.js';
import {IMPORT_TABLES,IMPORT_SQL} from './import-schema.js';
import { EXPERIENCE_TABLES, EXPERIENCE_SQL, MATERIAL_VERSION_CAPTURE_BODY, MATERIAL_VERSION_IMMUTABLE_BODY, MATERIAL_VERSION_TRIGGER } from './experience-schema.js';
import { PAGE_LEARNING_TABLES, PAGE_LEARNING_SQL } from './page-learning-schema.js';
import { MINI_APP_TABLES, MINI_APP_SQL, MINI_APP_OWNER_BODY, MINI_APP_IMMUTABLE_BODY } from './mini-app-schema.js';
import { ASSIGNMENT_TABLES, ASSIGNMENT_SQL, ASSIGNMENT_OWNER_BODY, ASSIGNMENT_IMMUTABLE_BODY } from './assignment-schema.js';
import { MATCH_SESSIONS_TABLES, MATCH_SESSIONS_SQL, MATCH_SESSION_OWNER_BODY, MATCH_SESSION_IMMUTABLE_BODY, MATCH_ACTION_IMMUTABLE_BODY } from './match-sessions-schema.js';
import { READING_BUILDS_TABLES, READING_BUILDS_SQL, READING_BUILDS_OWNER_BODY, READING_BUILDS_IMMUTABLE_BODY } from './reading-builds-schema.js';
import {SLIM_PLAN_TABLES,SLIM_PLAN_SQL,SLIM_PLAN_OWNER_BODY,SLIM_PLAN_IMMUTABLE_BODY} from './slim-plan-schema.js';
import { AI_CALL_TABLES, AI_CALL_SQL, AI_CALL_GUARD } from './ai-call-schema.js';
import { PROFILE_TABLES, PROFILE_SQL, PROFILE_IMMUTABLE } from './learning-profile-schema.js';
import { LEARNER_IDENTITY_TABLES, LEARNER_IDENTITY_SQL, LEARNER_IDENTITY_GUARD } from './learner-identities-schema.js';
import { LEARNER_TABLES, LEARNER_SQL, LEARNER_GUARD } from './learner-schema.js';
import { KNOWLEDGE_STATUS_TABLES, KNOWLEDGE_STATUS_SQL, KNOWLEDGE_STATUS_GUARD } from './knowledge-statuses-schema.js';
import { KNOWLEDGE_EVALUATION_TABLES, KNOWLEDGE_EVALUATION_SQL, KNOWLEDGE_EVALUATION_GUARD } from './knowledge-evaluations-schema.js';
import { CURRICULUM_KNOWLEDGE_TABLES, CURRICULUM_KNOWLEDGE_SQL, CURRICULUM_KNOWLEDGE_GUARD } from './curriculum-knowledge-schema.js';
import { KNOWLEDGE_PRACTICE_TABLES, KNOWLEDGE_PRACTICE_SQL, KNOWLEDGE_PRACTICE_GUARD, KNOWLEDGE_PRACTICE_LESSON_GUARD, LEGACY_ADAPTIVE_MAINLINE } from './knowledge-practices-schema.js';
import { COURSE_TABLES, COURSE_SQL, COURSE_GUARD } from './courses-schema.js';
import { LESSON_TABLES, LESSON_SQL, LESSON_GUARD } from './lesson-sessions-schema.js';
import { TEACHING_TABLES, TEACHING_SQL, TEACHING_GUARD, TEACHING_LETTA_GUARD } from './teaching-agent-schema.js';
import { PREPARATION_TABLES, PREPARATION_SQL, PREPARATION_GUARD, ADAPTIVE_COURSE_GUARD, ADAPTIVE_LESSON_GUARD } from './lesson-preparations-schema.js';
import { LETTA_TABLES, LETTA_SQL, LETTA_GUARD } from './letta-schema.js';
import { LETTA_GATEWAY_TABLES, LETTA_GATEWAY_SQL, LETTA_GATEWAY_GUARD } from './letta-gateway-schema.js';
import { LETTA_CHAT_TABLES, LETTA_CHAT_SQL, LETTA_CHAT_GUARD } from './letta-chat-schema.js';
import {COPY_TABLES,COPY_SQL} from './copy-schema.js';
import {TRASH_TABLES,TRASH_SQL} from './trash-schema.js';
import {FOLDER_TABLES,FOLDERS_SQL} from './folders-schema.js';
import {CALENDAR_TABLES,CALENDAR_SQL} from './calendar-schema.js';
import {PLAN_TABLES,PLANS_SQL} from './plans-schema.js';
import { NOTE_TABLES, NOTES_SQL } from './notes-schema.js';
import { MISTAKE_TABLES, MISTAKES_SQL } from './mistakes-schema.js';
import { SPACED_TABLES, SPACED_SQL, SCHEDULE_OWNER_BODY } from './spaced-review-schema.js';
import { createHash } from 'node:crypto';
import type { Db, Queryable, Transaction } from './db.js';
import { STUDY_FILES_SQL } from './study-files-schema.js';
import { STUDY_SCHEMA_SQL } from './study-schema.js';
import { GENERATION_IMMUTABLE_BODY, GENERATION_SCHEMA_SQL } from './generation-schema.js';
import { CHAT_IMMUTABLE_BODY, CHAT_SCHEMA_SQL, CHAT_TABLES } from './chat-schema.js';
import { FLASHCARDS_SCHEMA_SQL, FLASHCARD_TABLES } from './flashcards-schema.js';
import { QUIZZES_SCHEMA_SQL, QUIZ_TABLES } from './quizzes-schema.js';

const name = 'studyc_sets_and_text_materials';
const checksum = createHash('sha256').update(`${name}\n${STUDY_SCHEMA_SQL}`).digest('hex');
const fileName = 'studyc_source_files';
const fileChecksum = createHash('sha256').update(`${fileName}\n${STUDY_FILES_SQL}`).digest('hex');
const generationName = 'studyc_generation_tasks';
const generationChecksum = createHash('sha256').update(`${generationName}\n${GENERATION_SCHEMA_SQL}`).digest('hex');
const registrySql = `CREATE TABLE IF NOT EXISTS studyc_schema_migrations (
  version integer PRIMARY KEY,
  name text NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  schema_fingerprint text NOT NULL CHECK (schema_fingerprint ~ '^[0-9a-f]{64}$'),
  adopted boolean NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

/** Existing shared identity contract. This definition is validated, never installed by StudyC. */
export const SHARED_ACTIVE_USER_BODY = `
BEGIN
  PERFORM 1 FROM users WHERE id = NEW.user_id AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account no longer accepts writes' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
`;

type MigrationRow = { version: number; name: string; checksum: string; schema_fingerprint: string; adopted: boolean };
type Column = { name: string; type: string; required: boolean; default: string | null; identity: string; generated: string };
const whitespace = (value: string) => value.trim().replace(/\s+/g, ' ');
const hash = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  return JSON.stringify(value);
}

async function exists(q: Queryable, table: string) {
  const [row] = await q.query<{ present: boolean }>('SELECT to_regclass($1) IS NOT NULL AS present', [table]);
  return row!.present;
}

async function columns(q: Queryable, table: string): Promise<Column[]> {
  return q.query<Column>(`SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull AS required, pg_get_expr(d.adbin,d.adrelid) AS default,
    a.attidentity AS identity, a.attgenerated AS generated
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid=to_regclass($1) AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`, [table]);
}

async function requireSharedIdentity(q: Queryable): Promise<void> {
  const userColumns = await columns(q, 'users');
  if (!userColumns.some(c => c.name === 'id' && c.type === 'uuid' && c.required)
    || !userColumns.some(c => c.name === 'deleted_at' && c.type === 'timestamp with time zone')) {
    throw new Error('Shared identity users schema is missing or incompatible; StudyC does not create accounts');
  }
  const rates = await columns(q, 'request_rate_limits');
  const types = rates.map(c => `${c.name}:${c.type}:${c.required}`).sort();
  if (stable(types) !== stable(['key_hash:text:true', 'hits:timestamp with time zone[]:true', 'expires_at:timestamp with time zone:true'].sort())) {
    throw new Error('Shared request limiter schema is missing or incompatible');
  }
  const [primary] = await q.query<{ definition: string }>(`SELECT pg_get_constraintdef(oid,true) AS definition FROM pg_constraint
    WHERE conrelid=to_regclass('request_rate_limits') AND contype='p'`);
  if (primary?.definition !== 'PRIMARY KEY (key_hash)') throw new Error('Shared request limiter key constraint is incompatible');
  const [fn] = await q.query<{ body: string; security_definer: boolean; language: string; result: string }>(`SELECT p.prosrc AS body,
    p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('planplan_active_user_write()')`);
  if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger'
    || whitespace(fn.body) !== whitespace(SHARED_ACTIVE_USER_BODY)) throw new Error('Shared account deletion trigger contract is incompatible');
}

async function tableShape(q: Queryable, table: string) {
  const [relation] = await q.query<{ kind: string; rls: boolean; force_rls: boolean }>(`SELECT relkind AS kind,
    relrowsecurity AS rls,relforcerowsecurity AS force_rls FROM pg_class WHERE oid=to_regclass($1)`, [table]);
  if (!relation || relation.kind !== 'r') throw new Error('StudyC requires ordinary tables');
  const constraints = await q.query(`SELECT contype,condeferrable,condeferred,convalidated,
    pg_get_constraintdef(oid,true) AS definition FROM pg_constraint WHERE conrelid=to_regclass($1)`, [table]);
  const indexes = await q.query(`SELECT i.indisunique,i.indisprimary,i.indisvalid,i.indisready,i.indnkeyatts,i.indnatts,
    i.indoption::text AS options, i.indcollation::text AS collations, am.amname AS method,
    pg_get_expr(i.indpred,i.indrelid,true) AS predicate,
    ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,i.indnatts) AS key(k)) AS columns
    FROM pg_index i JOIN pg_class idx ON idx.oid=i.indexrelid JOIN pg_am am ON am.oid=idx.relam
    WHERE i.indrelid=to_regclass($1)`, [table]);
  const triggers = await q.query(`SELECT t.tgtype,t.tgenabled,t.tgattr::text AS attributes,encode(t.tgargs,'hex') AS args,
    pg_get_expr(t.tgqual,t.tgrelid,true) AS predicate,p.proname AS function,n.nspname AS function_schema
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE t.tgrelid=to_regclass($1) AND NOT t.tgisinternal`, [table]);
  const normalize = (value: unknown) => JSON.parse(JSON.stringify(value)
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_sets/g, 'study_sets')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_materials/g, 'study_materials')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_users/g, 'users'));
  const sorted = (values: unknown[]) => values.map(normalize).sort((a, b) => stable(a).localeCompare(stable(b)));
  return { relation, columns: await columns(q, table), constraints: sorted(constraints), indexes: sorted(indexes), triggers: sorted(triggers) };
}

async function actualShape(q: Queryable) {
  const materials = await tableShape(q, 'study_materials');
  // v16 fingerprints its approved additive history trigger separately. Keep the
  // historical v1 projection unchanged rather than rewriting its fingerprint.
  materials.triggers = materials.triggers.filter(trigger => trigger.function !== 'studyc_capture_material_version');
  return { sets: await tableShape(q, 'study_sets'), materials };
}

async function fileShape(q: Queryable) {
  return { files: await tableShape(q, 'study_source_files'), pages: await tableShape(q, 'study_source_pages') };
}

/** The migrator alone creates private temporary reference tables. Runtime checks are read-only. */
async function verifyExactSchema(q: Transaction): Promise<string> {
  const temporarySql = STUDY_SCHEMA_SQL
    .replace(/\bstudy_sets\b/g, 'studyc_expected_sets').replace(/\bstudy_materials\b/g, 'studyc_expected_materials')
    .replace(/\busers\(id\)/g, 'studyc_expected_users(id)')
    .replace(/CREATE TABLE/g, 'CREATE TEMP TABLE')
    .replace(/study_sets_owner_created/g, 'studyc_expected_sets_created').replace(/study_materials_owner_set_created/g, 'studyc_expected_materials_created');
  await q.query('CREATE TEMP TABLE studyc_expected_users (id uuid PRIMARY KEY)');
  await q.exec(temporarySql);
  const expected = { sets: await tableShape(q, 'studyc_expected_sets'), materials: await tableShape(q, 'studyc_expected_materials') };
  const actual = await actualShape(q);
  if (stable(actual) !== stable(expected)) throw new Error('Existing StudyC tables do not exactly match the approved schema; refusing adoption');
  await q.exec('DROP TABLE studyc_expected_materials; DROP TABLE studyc_expected_sets; DROP TABLE studyc_expected_users;');
  return hash(actual);
}

async function readHistory(q: Queryable): Promise<MigrationRow[]> {
  return q.query<MigrationRow>('SELECT version,name,checksum,schema_fingerprint,adopted FROM studyc_schema_migrations ORDER BY version');
}

function requireVersion(row: MigrationRow | undefined, version: number, migrationName: string, migrationChecksum: string): MigrationRow {
  if (!row || row.version !== version || row.name !== migrationName || row.checksum !== migrationChecksum
    || !/^[0-9a-f]{64}$/.test(row.schema_fingerprint)) throw new Error('StudyC migration history mismatch');
  return row;
}

async function verifyFileSchema(q: Transaction): Promise<string> {
  // Temporary tables cannot reference permanent tables, so the reference copy gets temporary parents.
  await q.exec(`CREATE TEMP TABLE studyc_expected_users (id uuid PRIMARY KEY);
    CREATE TEMP TABLE studyc_expected_sets (id uuid NOT NULL, user_id uuid NOT NULL, PRIMARY KEY (id), UNIQUE (id, user_id));
    CREATE TEMP TABLE studyc_expected_materials (id uuid PRIMARY KEY);`);
  const temporarySql = STUDY_FILES_SQL
    .replace(/\bstudy_source_files\b/g, 'studyc_expected_files').replace(/\bstudy_source_pages\b/g, 'studyc_expected_pages')
    .replace(/\busers\(id\)/g, 'studyc_expected_users(id)')
    .replace(/\bstudy_sets\(id, user_id\)/g, 'studyc_expected_sets(id, user_id)')
    .replace(/\bstudy_materials\(id\)/g, 'studyc_expected_materials(id)')
    .replace(/CREATE TABLE/g, 'CREATE TEMP TABLE')
    .replace('study_source_files_owner_set_created', 'studyc_expected_files_created');
  await q.exec(temporarySql);
  const expected = { files: await tableShape(q, 'studyc_expected_files'), pages: await tableShape(q, 'studyc_expected_pages') };
  const actual = await fileShape(q);
  const normalize = (value: unknown) => JSON.parse(JSON.stringify(value)
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_files/g, 'study_source_files')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_pages/g, 'study_source_pages')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_users/g, 'users')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_sets/g, 'study_sets')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_materials/g, 'study_materials'));
  if (stable(normalize(actual)) !== stable(normalize(expected))) throw new Error('Existing StudyC file tables do not exactly match the approved schema; refusing adoption');
  await q.exec('DROP TABLE studyc_expected_pages; DROP TABLE studyc_expected_files; DROP TABLE studyc_expected_materials; DROP TABLE studyc_expected_sets; DROP TABLE studyc_expected_users;');
  return hash(actual);
}

async function generationShape(q: Queryable, legacy = false, learningV4 = false, learningV9 = false, learningV18 = false, learningV19 = false) {
  const [fn] = await q.query<{ body: string; security_definer: boolean; language: string; result: string }>(`SELECT p.prosrc AS body,
    p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_generation_immutable()')`);
  if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger'
    || whitespace(fn.body) !== whitespace(GENERATION_IMMUTABLE_BODY)) throw new Error('StudyC generation immutable function drift');
  const jobs = await tableShape(q, 'study_generation_jobs');
  // v35 owns the added kind. Preserve every older stored fingerprint.
  if (await exists(q,'study_lesson_agent_turns')) for (const item of jobs.constraints) {
    if(item.contype==='c' && /\bkind\b/.test(item.definition)) item.definition=item.definition.replace(/, 'lesson_turn'::text/g,'');
  }
  // v4 only widens the kind constraint. Historical v3 fingerprints remain unchanged;
  // v4 separately fingerprints the full current definition, so this projection cannot hide drift.
  if (legacy) for (const item of jobs.constraints) {
    if (item.contype === 'c' && /\bkind\b/.test(item.definition)) item.definition = "CHECK (kind = 'study_outline'::text)";
  }
  // v9 owns the expanded constraint fingerprint; retain the exact v4 projection.
  if (learningV4 && await exists(q,'study_notes')) for(const item of jobs.constraints) {
    if(item.contype==='c' && /\bkind\b/.test(item.definition)) item.definition="CHECK (kind = ANY (ARRAY['study_outline'::text, 'chat_answer'::text, 'flashcards'::text, 'quiz'::text]))";
  }
  // v18 widens only this CHECK. Preserve the historical v9 projection; v18
  // separately fingerprints the exact new constraint, so drift remains visible.
  if (learningV9 && await exists(q,'study_mini_app_builds')) for (const item of jobs.constraints) {
    if (item.contype === 'c' && /\bkind\b/.test(item.definition)) item.definition="CHECK (kind = ANY (ARRAY['study_outline'::text, 'chat_answer'::text, 'flashcards'::text, 'quiz'::text, 'study_note'::text]))";
  }
  if (learningV18 && await exists(q,'study_assignment_submissions')) for (const item of jobs.constraints) {
    if (item.contype === 'c' && /\bkind\b/.test(item.definition)) item.definition="CHECK (kind = ANY (ARRAY['study_outline'::text, 'chat_answer'::text, 'flashcards'::text, 'quiz'::text, 'study_note'::text, 'mini_app'::text]))";
  }
  // v21 adds the private reading kind. Keep v19's stored definition intact;
  // the v21 fingerprint below owns and verifies the complete new constraint.
  if (learningV19 && await exists(q,'study_reading_builds')) for (const item of jobs.constraints) {
    if (item.contype === 'c' && /\bkind\b/.test(item.definition)) item.definition="CHECK (kind = ANY (ARRAY['study_outline'::text, 'chat_answer'::text, 'flashcards'::text, 'quiz'::text, 'study_note'::text, 'mini_app'::text, 'assignment_grade'::text]))";
  }
  return { jobs, attempts: await tableShape(q, 'study_generation_attempts'),
    budget: await tableShape(q, 'study_generation_daily_budget'), immutable: { ...fn, body: whitespace(fn.body) } };
}

async function verifyGenerationSchema(q: Transaction): Promise<string> {
  await q.exec(`CREATE TEMP TABLE studyc_expected_users (id uuid PRIMARY KEY);
    CREATE TEMP TABLE studyc_expected_sets (id uuid NOT NULL,user_id uuid NOT NULL,PRIMARY KEY(id),UNIQUE(id,user_id));`);
  const temporary = GENERATION_SCHEMA_SQL.slice(GENERATION_SCHEMA_SQL.indexOf('CREATE TABLE study_generation_jobs'))
    .replace(/\bstudy_generation_jobs\b/g, 'studyc_expected_generation_jobs')
    .replace(/\bstudy_generation_attempts\b/g, 'studyc_expected_generation_attempts')
    .replace(/\bstudy_generation_daily_budget\b/g, 'studyc_expected_generation_budget')
    .replace(/\busers\(id\)/g, 'studyc_expected_users(id)')
    .replace(/\bstudy_sets\(id,user_id\)/g, 'studyc_expected_sets(id,user_id)')
    .replace(/CREATE TABLE/g, 'CREATE TEMP TABLE')
    .replace(/study_generation_jobs_owner_set_created/g, 'studyc_expected_generation_created')
    .replace(/study_generation_attempts_queue/g, 'studyc_expected_generation_queue')
    .replace(/study_generation_attempts_budget/g, 'studyc_expected_generation_usage');
  await q.exec(temporary);
  const actual = await generationShape(q);
  const expected = { jobs: await tableShape(q, 'studyc_expected_generation_jobs'), attempts: await tableShape(q, 'studyc_expected_generation_attempts'),
    budget: await tableShape(q, 'studyc_expected_generation_budget'), immutable: actual.immutable };
  const normalize = (value: unknown) => JSON.parse(JSON.stringify(value)
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_generation_jobs/g, 'study_generation_jobs')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_generation_attempts/g, 'study_generation_attempts')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_generation_budget/g, 'study_generation_daily_budget')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_users/g, 'users')
    .replace(/(?:pg_temp_\d+\.)?studyc_expected_sets/g, 'study_sets'));
  if (stable(normalize(actual)) !== stable(normalize(expected))) throw new Error('Existing StudyC generation tables do not exactly match the approved schema');
  await q.exec('DROP TABLE studyc_expected_generation_attempts; DROP TABLE studyc_expected_generation_jobs; DROP TABLE studyc_expected_generation_budget; DROP TABLE studyc_expected_sets; DROP TABLE studyc_expected_users;');
  return hash(actual);
}

export const LEARNING_MIGRATIONS = [
  { version: 4, name: 'studyc_chat_and_learning_generations', sql: CHAT_SCHEMA_SQL, tables: CHAT_TABLES },
  { version: 5, name: 'studyc_flashcards', sql: FLASHCARDS_SCHEMA_SQL, tables: FLASHCARD_TABLES },
  { version: 6, name: 'studyc_quizzes', sql: QUIZZES_SCHEMA_SQL, tables: QUIZ_TABLES },
  { version: 7, name: 'studyc_spaced_review', sql: SPACED_SQL, tables: SPACED_TABLES },
  { version: 8, name: 'studyc_mistake_review', sql: MISTAKES_SQL, tables: MISTAKE_TABLES },
  { version: 9, name: 'studyc_generated_notes', sql: NOTES_SQL, tables: NOTE_TABLES },
  { version: 10, name: 'studyc_study_plans', sql: PLANS_SQL, tables: PLAN_TABLES },
  { version: 11, name: 'studyc_learning_calendar', sql: CALENDAR_SQL, tables: CALENDAR_TABLES },
  { version: 12, name: 'studyc_folders', sql: FOLDERS_SQL, tables: FOLDER_TABLES },
  { version: 13, name: 'studyc_trash', sql: TRASH_SQL, tables: TRASH_TABLES },
  { version: 14, name: 'studyc_content_copy', sql: COPY_SQL, tables: COPY_TABLES },
  { version: 15, name: 'studyc_local_import', sql: IMPORT_SQL, tables: IMPORT_TABLES },
  { version: 16, name: 'studyc_page_experiences_and_material_history', sql: EXPERIENCE_SQL, tables: EXPERIENCE_TABLES },
  { version: 17, name: 'studyc_card_favorites_and_plan_units', sql: PAGE_LEARNING_SQL, tables: PAGE_LEARNING_TABLES },
  { version: 18, name: 'studyc_declarative_mini_app_versions', sql: MINI_APP_SQL, tables: MINI_APP_TABLES },
  { version: 19, name: 'studyc_formal_assignment_submissions', sql: ASSIGNMENT_SQL, tables: ASSIGNMENT_TABLES },
  { version: 20, name: 'studyc_match_sessions_and_action_receipts', sql: MATCH_SESSIONS_SQL, tables: MATCH_SESSIONS_TABLES },
  { version: 21, name: 'studyc_generated_reading_articles', sql: READING_BUILDS_SQL, tables: READING_BUILDS_TABLES },
  { version: 22, name: 'studyc_slim_learning_plans', sql: SLIM_PLAN_SQL, tables: SLIM_PLAN_TABLES },
  { version: 23, name: 'studyc_ai_call_ledger', sql: AI_CALL_SQL, tables: AI_CALL_TABLES },
  { version: 24, name: 'studyc_learning_profiles', sql: PROFILE_SQL, tables: PROFILE_TABLES },
  { version: 25, name: 'studyc_letta_execution_mappings', sql: LETTA_SQL, tables: LETTA_TABLES },
  { version: 26, name: 'studyc_letta_gateway_grants', sql: LETTA_GATEWAY_SQL, tables: LETTA_GATEWAY_TABLES },
  { version: 27, name: 'studyc_letta_chat_adoption', sql: LETTA_CHAT_SQL, tables: LETTA_CHAT_TABLES },
  { version: 28, name: 'studyc_memory_control', sql: MEMORY_CONTROL_SQL, tables: MEMORY_CONTROL_TABLES },
  { version: 29, name: 'studyc_material_chunk_indexes', sql: MATERIAL_INDEX_SQL, tables: MATERIAL_INDEX_TABLES },
  { version: 30, name:'studyc_chapter_plan_summaries',sql:CHAPTER_SQL,tables:CHAPTER_TABLES },
  {version:31,name:'studyc_slim_business_metrics',sql:METRICS_SQL,tables:METRICS_TABLES},
  {version:32,name:'studyc_single_learner_cards',sql:LEARNER_SQL,tables:LEARNER_TABLES},
  {version:33,name:'studyc_reviewed_course_versions',sql:COURSE_SQL,tables:COURSE_TABLES},
  {version:34,name:'studyc_lesson_sessions_and_evidence',sql:LESSON_SQL,tables:LESSON_TABLES},
  {version:35,name:'studyc_scoped_teaching_agent_turns',sql:TEACHING_SQL,tables:TEACHING_TABLES},
  {version:36,name:'studyc_adaptive_lesson_preparations',sql:PREPARATION_SQL,tables:PREPARATION_TABLES},
  {version:37,name:'studyc_builtin_course_classrooms',sql:CLASSROOM_SQL,tables:CLASSROOM_TABLES},
  {version:38,name:'studyc_classroom_ai_queue_links',sql:CLASSROOM_AI_SQL,tables:CLASSROOM_AI_TABLES},
  {version:39,name:'studyc_parent_knowledge_statuses',sql:KNOWLEDGE_STATUS_SQL,tables:KNOWLEDGE_STATUS_TABLES},
  {version:40,name:'studyc_stable_learner_identities',sql:LEARNER_IDENTITY_SQL,tables:LEARNER_IDENTITY_TABLES},
  {version:41,name:'studyc_knowledge_evidence_evaluations',sql:KNOWLEDGE_EVALUATION_SQL,tables:KNOWLEDGE_EVALUATION_TABLES},
  {version:42,name:'studyc_knowledge_guided_practice',sql:KNOWLEDGE_PRACTICE_SQL,tables:KNOWLEDGE_PRACTICE_TABLES},
  {version:43,name:'studyc_curriculum_knowledge',sql:CURRICULUM_KNOWLEDGE_SQL,tables:CURRICULUM_KNOWLEDGE_TABLES},
  {version:44,name:'studyc_course_context_snapshots',sql:COURSE_CONTEXT_SQL,tables:COURSE_CONTEXT_TABLES},
  { version: 45, name: 'studyc_pa', sql: PA_SQL, tables: PA_TABLES },
];

// Catch conflicting branch allocations before any DDL. Never infer a version
// from a live database, where the number may already belong to a different SQL.
export function assertLearningMigrationOrder(entries: readonly { version: number }[]) {
  for (const [index, entry] of entries.entries()) {
    if (entry.version !== index + 4) throw new Error(`Expected StudyC migration v${index + 4}, got v${entry.version}`);
  }
}
assertLearningMigrationOrder(LEARNING_MIGRATIONS);
const additionChecksum = (migration: typeof LEARNING_MIGRATIONS[number]) => createHash('sha256').update(`${migration.name}\n${migration.sql}`).digest('hex');
async function legacyLessonShape(q:Queryable) {
  const shape=await tableShape(q,'study_lesson_sessions');
  if(!await exists(q,'study_knowledge_practices'))return shape;
  shape.columns=shape.columns.filter(c=>c.name!=='practice_id');
  shape.constraints=shape.constraints.filter(c=>!c.definition.includes('practice_id')).map(c=>({...c,definition:c.definition.replace('ARRAY[1, 2, 3]','ARRAY[1, 2]')}));
  shape.constraints.push({contype:'c',condeferrable:false,condeferred:false,convalidated:true,definition:LEGACY_ADAPTIVE_MAINLINE});
  shape.constraints.sort((a,b)=>stable(a).localeCompare(stable(b)));
  shape.indexes=shape.indexes.filter(i=>!i.predicate?.includes('path_version = 3')).map(i=>({...i,predicate:i.predicate?.replace(' AND path_version <> 3','').replace("(status = ANY (ARRAY['active'::text, 'paused'::text]))","status = ANY (ARRAY['active'::text, 'paused'::text])")??null}));
  shape.indexes.sort((a,b)=>stable(a).localeCompare(stable(b)));
  return shape;
}
async function additionShape(q: Queryable, migration: typeof LEARNING_MIGRATIONS[number]) {
  const tables: Record<string, unknown> = {};
  for (const table of migration.tables){
    const shape=table==='study_lesson_sessions'&&migration.version<42?await legacyLessonShape(q):await tableShape(q,table);
    if(migration.version===16&&table==='study_material_versions')shape.triggers=shape.triggers.filter(t=>t.function!=='studyc_queue_material_index');
    if(migration.version===25 && await exists(q,'study_lesson_agent_turns')) {
      if(table==='study_letta_runtimes') {
        shape.constraints.push({contype:'c',condeferrable:false,condeferred:false,convalidated:true,definition:"CHECK (status <> 'ready'::text OR external_agent_id IS NOT NULL)"});
        shape.constraints.sort((a,b)=>stable(a).localeCompare(stable(b)));
      }
      if(table==='study_letta_submissions') {
        shape.columns=shape.columns.filter(c=>!['execution_kind','teaching_conversation_id','teaching_context_sha256'].includes(c.name)).map(c=>['conversation_id','source_scope_sha256'].includes(c.name)?{...c,required:true}:c);
        shape.constraints=shape.constraints.filter(c=>!/(?:execution_kind|teaching_conversation_id|teaching_context_sha256)/.test(c.definition));
        // PostgreSQL 18 exposes NOT NULL as catalog constraints too.
        if(shape.constraints.some(c=>c.contype==='n')) {
          for(const column of ['conversation_id','source_scope_sha256'])shape.constraints.push({contype:'n',condeferrable:false,condeferred:false,convalidated:true,definition:`NOT NULL ${column}`});
          shape.constraints.sort((a,b)=>stable(a).localeCompare(stable(b)));
        }
      }
    }
    if (migration.version >= 33 && migration.version <= 35 && await exists(q,'study_lesson_preparations')) {
      if(migration.version===33&&table==='study_courses'){
        shape.columns=shape.columns.filter(c=>!['purpose','preparation_id'].includes(c.name));
        shape.constraints=shape.constraints.filter(c=>!/(?:purpose|preparation_id)/.test(c.definition));
      }
      if(migration.version===34&&table==='study_lesson_sessions'){
        const added=['purpose','preparation_id','path_version','adaptation_snapshot','adaptation_sha256','child_choice','adult_availability'];
        shape.columns=shape.columns.filter(c=>!added.includes(c.name));
        shape.constraints=shape.constraints.filter(c=>!added.some(name=>c.definition.includes(name))&&!c.definition.includes('jsonb_array_length(mainline)')&&!/^CHECK \(step_index/.test(c.definition));
        for(const definition of ["CHECK (jsonb_typeof(mainline) = 'array'::text AND jsonb_array_length(mainline) = 7)","CHECK (step_index >= 0 AND step_index <= 7)","CHECK (status = 'completed'::text AND step_index = 7 AND completed_at IS NOT NULL OR status <> 'completed'::text AND step_index < 7 AND completed_at IS NULL)"])shape.constraints.push({contype:'c',condeferrable:false,condeferred:false,convalidated:true,definition});
        shape.constraints.sort((a,b)=>stable(a).localeCompare(stable(b)));
      }
      if(migration.version===34&&table==='study_lesson_commands')for(const c of shape.constraints)c.definition=c.definition.replace(/, 'clarify_concept'::text/g,'');
      if(migration.version===35&&table==='study_lesson_agent_turns')for(const c of shape.constraints)if(c.contype==='c'&&c.definition==='CHECK (step_index >= 0 AND step_index <= 15)')c.definition='CHECK (step_index >= 0 AND step_index <= 6)';
    }
    if ((migration.version === 32 || migration.version === 37) && await exists(q,'study_learner_identities')) {
      if(migration.version===32&&table==='study_learners') {
        shape.constraints=shape.constraints.filter(c=>!c.definition.includes('REFERENCES study_learner_identities'));
      }
      if(migration.version===37&&table==='study_classroom_sessions') {
        shape.triggers=shape.triggers.filter(t=>t.function!=='studyc_learner_identity_guard');
        shape.constraints=shape.constraints.filter(c=>!c.definition.includes('REFERENCES study_learner_identities')&&!c.definition.includes('learner_card_version IS NULL OR learner_id IS NOT NULL'));
        for(const definition of ['FOREIGN KEY (learner_id, user_id) REFERENCES study_learners(id, user_id) ON DELETE CASCADE','CHECK ((learner_id IS NULL) = (learner_card_version IS NULL))'])shape.constraints.push({contype:definition.startsWith('FOREIGN')?'f':'c',condeferrable:false,condeferred:false,convalidated:true,definition});
        shape.constraints.sort((a,b)=>stable(a).localeCompare(stable(b)));
      }
    }
    tables[table]=shape;
  }
  if (migration.name === 'studyc_pa') {
    const [fn] = await q.query<{ body: string; security_definer: boolean; language: string; result: string }>(
      `SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result
       FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_pa_guard()')`);
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger'
      || fn.body !== PA_GUARD) throw new Error('StudyC PA function drift');
    return { tables, guard: fn };
  }
  if (migration.version === 44) {
    const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_course_context_guard()')`);
    if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(COURSE_CONTEXT_GUARD))throw Error('StudyC course context function drift');
    return{tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 43) {
    const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_curriculum_knowledge_guard()')`);
    if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(CURRICULUM_KNOWLEDGE_GUARD))throw Error('StudyC curriculum knowledge function drift');
    return{tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 42) {
    const functions=[];
    for(const [name,body] of [['studyc_knowledge_practice_guard',KNOWLEDGE_PRACTICE_GUARD],['studyc_lesson_guard',KNOWLEDGE_PRACTICE_LESSON_GUARD]]) {
      const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[name+'()']);
      if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(body!))throw Error('StudyC knowledge practice function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    return{tables,functions,sessions:await tableShape(q,'study_lesson_sessions')};
  }
  if (migration.version === 41) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_knowledge_evaluation_guard()')`);
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(KNOWLEDGE_EVALUATION_GUARD)) throw new Error('StudyC knowledge evaluation function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 40) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_learner_identity_guard()')`);
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(LEARNER_IDENTITY_GUARD)) throw new Error('StudyC learner identity function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)},profiles:await tableShape(q,'study_learners'),classrooms:await tableShape(q,'study_classroom_sessions')};
  }
  if (migration.version === 39) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_knowledge_status_guard()')`);
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(KNOWLEDGE_STATUS_GUARD)) throw new Error('StudyC knowledge status function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if(migration.version===38){
    const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_classroom_ai_guard()')`);
    if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(CLASSROOM_AI_GUARD))throw Error('StudyC classroom AI function drift');
    return{tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if(migration.version===37){
    const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_classroom_guard()')`);
    if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(CLASSROOM_GUARD))throw Error('StudyC classroom function drift');
    return{tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if(migration.version===36){
    const functions=[];
    for(const [name,body] of [['studyc_preparation_guard',PREPARATION_GUARD],['studyc_course_guard',ADAPTIVE_COURSE_GUARD],['studyc_lesson_guard',ADAPTIVE_LESSON_GUARD]]){
      const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[name+'()']);
      const expected=name==='studyc_lesson_guard'&&await exists(q,'study_knowledge_practices')?KNOWLEDGE_PRACTICE_LESSON_GUARD:body!;
      if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(expected))throw Error('StudyC preparation function drift');functions.push({...fn,body:whitespace(body!)});
    }
    return{tables,functions,courses:await tableShape(q,'study_courses'),sessions:await legacyLessonShape(q),commands:await tableShape(q,'study_lesson_commands'),turns:await tableShape(q,'study_lesson_agent_turns')};
  }
  if(migration.version===35) {
    const functions=[];
    for(const [name,body] of [['studyc_teaching_guard',TEACHING_GUARD],['studyc_letta_guard',TEACHING_LETTA_GUARD]]) {
      const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[name+'()']);
      if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(body!))throw Error('StudyC teaching function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    return {tables,functions,runtime:await tableShape(q,'study_letta_runtimes'),submissions:await tableShape(q,'study_letta_submissions'),jobs:await tableShape(q,'study_generation_jobs')};
  }
  if (migration.version === 34) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_lesson_guard()')`);
    const expected=await exists(q,'study_knowledge_practices')?KNOWLEDGE_PRACTICE_LESSON_GUARD:await exists(q,'study_lesson_preparations')?ADAPTIVE_LESSON_GUARD:LESSON_GUARD;
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(expected)) throw new Error('StudyC lesson function drift');
    return {tables,guard:{...fn,body:whitespace(LESSON_GUARD)}};
  }
  if (migration.version === 33) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_course_guard()')`);
    const expected=await exists(q,'study_lesson_preparations')?ADAPTIVE_COURSE_GUARD:COURSE_GUARD;
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(expected)) throw new Error('StudyC course function drift');
    return {tables,guard:{...fn,body:whitespace(COURSE_GUARD)}};
  }
  if (migration.version === 32) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_learner_guard()')`);
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(LEARNER_GUARD)) throw new Error('StudyC learner function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if(migration.version===31){const [fn]=await q.query<{body:string;definer:boolean}>("SELECT prosrc AS body,prosecdef AS definer FROM pg_proc WHERE oid=to_regprocedure('studyc_slim_metrics_guard()')");if(!fn||fn.definer||whitespace(fn.body)!==whitespace(METRICS_GUARD))throw Error('Metrics guard drift');return{tables,guard:whitespace(fn.body)}}
  if(migration.version===30){const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>("SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_chapter_guard()')");if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(CHAPTER_GUARD))throw Error('Chapter guard drift');return{tables,guard:whitespace(fn.body)}}
  if(migration.version===29){
    const functions=[];for(const [name,body] of [['studyc_material_index_guard',MATERIAL_INDEX_GUARD],['studyc_queue_material_index',MATERIAL_INDEX_QUEUE]]){
      const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[name+'()']);
      if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(body!))throw Error('StudyC material index guard drift');functions.push({...fn,body:whitespace(fn.body)});
    }
    const queue=await q.query<{name:string;definition:string;enabled:string}>(`SELECT t.tgname AS name,t.tgenabled AS enabled,pg_get_triggerdef(t.oid,true) AS definition FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid=to_regclass('study_material_versions') AND p.proname='studyc_queue_material_index' AND NOT t.tgisinternal`);
    if(queue.length!==1||queue[0]!.name!=='studyc_material_index_queue'||queue[0]!.enabled!=='O')throw Error('StudyC material index queue drift');return {tables,functions,queue};
  }
  if(migration.version===28){
    const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_memory_reset_guard()')`);
    if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(MEMORY_CONTROL_GUARD))throw Error('StudyC memory reset guard drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 27) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_letta_chat_guard()')`);
    if (!fn || fn.security_definer || fn.language!=='plpgsql' || fn.result!=='trigger' || whitespace(fn.body)!==whitespace(LETTA_CHAT_GUARD)) throw new Error('StudyC Letta chat function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 26) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_letta_gateway_guard()')`);
    if (!fn || fn.security_definer || fn.language!=='plpgsql' || fn.result!=='trigger' || whitespace(fn.body)!==whitespace(LETTA_GATEWAY_GUARD)) throw new Error('StudyC Letta gateway function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 25) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_letta_guard()')`);
    const expected=await exists(q,'study_lesson_agent_turns')?TEACHING_LETTA_GUARD:LETTA_GUARD;
    if (!fn || fn.security_definer || fn.language!=='plpgsql' || fn.result!=='trigger' || whitespace(fn.body)!==whitespace(expected)) throw new Error('StudyC Letta function drift');
    return {tables,guard:{...fn,body:whitespace(LETTA_GUARD)}};
  }
  if (migration.version === 24) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_profile_history_immutable()')`);
    if (!fn || fn.security_definer || fn.language!=='plpgsql' || fn.result!=='trigger' || whitespace(fn.body)!==whitespace(PROFILE_IMMUTABLE)) throw new Error('StudyC profile function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 23) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_ai_call_guard()')`);
    if (!fn || fn.security_definer || fn.language!=='plpgsql' || fn.result!=='trigger' || whitespace(fn.body)!==whitespace(AI_CALL_GUARD)) throw new Error('StudyC AI call function drift');
    return {tables,guard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 16) {
    const functions = [];
    for (const [name, body] of [['studyc_capture_material_version', MATERIAL_VERSION_CAPTURE_BODY], ['studyc_material_version_immutable', MATERIAL_VERSION_IMMUTABLE_BODY]]) {
      const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`, [name+'()']);
      if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body) !== whitespace(body!)) throw new Error('StudyC material history function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    const capture = await q.query<{name:string;definition:string;enabled:string}>(`SELECT t.tgname AS name,t.tgenabled AS enabled,pg_get_triggerdef(t.oid,true) AS definition FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid=to_regclass('study_materials') AND p.proname='studyc_capture_material_version' AND NOT t.tgisinternal`);
    if(capture.length!==1 || capture[0]!.name!==MATERIAL_VERSION_TRIGGER || capture[0]!.enabled!=='O') throw new Error('StudyC material history trigger drift');
    return {tables,functions,capture};
  }
  if (migration.version === 7) {
    const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_schedule_owner()')`);
    if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body)!==whitespace(SCHEDULE_OWNER_BODY)) throw new Error('StudyC schedule owner function drift');
    return {tables,ownerGuard:{...fn,body:whitespace(fn.body)}};
  }
  if (migration.version === 9) return {tables,generations:await generationShape(q,false,false,true)};
  if (migration.version === 18) {
    const functions = [];
    for (const [name, body] of [['studyc_mini_app_owner', MINI_APP_OWNER_BODY], ['studyc_mini_app_immutable', MINI_APP_IMMUTABLE_BODY]]) {
      const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`, [name+'()']);
      if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body)!==whitespace(body!)) throw new Error('StudyC Mini App function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    return {tables,functions,generations:await generationShape(q,false,false,false,true)};
  }
  if (migration.version === 19) {
    const functions = [];
    for (const [name, body] of [['studyc_assignment_submission_owner', ASSIGNMENT_OWNER_BODY], ['studyc_assignment_submission_immutable', ASSIGNMENT_IMMUTABLE_BODY]]) {
      const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`, [name+'()']);
      if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body)!==whitespace(body!)) throw new Error('StudyC assignment submission function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    return {tables,functions,generations:await generationShape(q,false,false,false,false,true)};
  }
  if (migration.version === 20 || migration.version === 21) {
    const functions = [];
    const guards = migration.version === 20
      ? [['studyc_match_session_owner', MATCH_SESSION_OWNER_BODY], ['studyc_match_session_immutable', MATCH_SESSION_IMMUTABLE_BODY], ['studyc_match_action_immutable', MATCH_ACTION_IMMUTABLE_BODY]]
      : [['studyc_reading_build_owner', READING_BUILDS_OWNER_BODY], ['studyc_reading_build_immutable', READING_BUILDS_IMMUTABLE_BODY]];
    for (const [name, body] of guards) {
      const [fn] = await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`, [name+'()']);
      if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger' || whitespace(fn.body)!==whitespace(body!)) throw new Error('StudyC learning continuity function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    return migration.version === 21 ? {tables,functions,generations:await generationShape(q)} : {tables,functions};
  }
  if (migration.version === 22) {
    const functions=[];
    for(const [name,body] of [['studyc_slim_plan_owner',SLIM_PLAN_OWNER_BODY],['studyc_slim_plan_immutable',SLIM_PLAN_IMMUTABLE_BODY]]){
      const [fn]=await q.query<{body:string;security_definer:boolean;language:string;result:string}>(`SELECT p.prosrc AS body,p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[name+'()']);
      if(!fn||fn.security_definer||fn.language!=='plpgsql'||fn.result!=='trigger'||whitespace(fn.body)!==whitespace(body!))throw new Error('StudyC Slim plan function drift');
      functions.push({...fn,body:whitespace(fn.body)});
    }
    return {tables,functions};
  }
  if (migration.version !== 4) return { tables };
  const [fn] = await q.query<{ body: string; security_definer: boolean; language: string; result: string }>(`SELECT p.prosrc AS body,
    p.prosecdef AS security_definer,l.lanname AS language,p.prorettype::regtype::text AS result
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('studyc_chat_turn_immutable()')`);
  if (!fn || fn.security_definer || fn.language !== 'plpgsql' || fn.result !== 'trigger'
    || whitespace(fn.body) !== whitespace(CHAT_IMMUTABLE_BODY)) throw new Error('StudyC chat immutable function drift');
  return { tables, generations: await generationShape(q,false,true), immutable: { ...fn, body: whitespace(fn.body) } };
}
async function migrateAdditions(q: Transaction, history: MigrationRow[]) {
  if (history.length > LEARNING_MIGRATIONS.at(-1)!.version) throw new Error('StudyC migration history mismatch');
  for (const migration of LEARNING_MIGRATIONS) {
    if (history.length < migration.version) {
      for (const table of migration.tables) if (await exists(q, table)) throw new Error('Partial or unregistered StudyC learning schema');
      await q.exec(migration.sql);
      await q.query('INSERT INTO studyc_schema_migrations(version,name,checksum,schema_fingerprint,adopted) VALUES($1,$2,$3,$4,false)',
        [migration.version, migration.name, additionChecksum(migration), hash(await additionShape(q, migration))]);
      history = await readHistory(q);
    }
    const row = requireVersion(history[migration.version - 1], migration.version, migration.name, additionChecksum(migration));
    if (hash(await additionShape(q, migration)) !== row.schema_fingerprint) throw new Error(`StudyC learning schema drift detected at migration ${migration.version}`);
  }
}

/** Never executes or edits PlanPlan schema_migrations, including its legacy migration 18. */
export async function migrate(db: Db): Promise<void> {
  await db.tx(async q => {
    await requireSharedIdentity(q);
    await q.exec(registrySql);
    let history = await readHistory(q);
    if (!history.length) {
      const hasSets = await exists(q, 'study_sets');
      const hasMaterials = await exists(q, 'study_materials');
      if (hasSets !== hasMaterials) throw new Error('Partial StudyC schema; refusing to overwrite or repair it automatically');
      if (!hasSets) await q.exec(STUDY_SCHEMA_SQL);
      const fingerprint = await verifyExactSchema(q);
      await q.query('INSERT INTO studyc_schema_migrations(version,name,checksum,schema_fingerprint,adopted) VALUES(1,$1,$2,$3,$4)',
        [name, checksum, fingerprint, hasSets]);
      history = await readHistory(q);
    }
    const saved = requireVersion(history[0], 1, name, checksum);
    if (hash(await actualShape(q)) !== saved.schema_fingerprint) throw new Error('StudyC schema drift detected');
    if (history.length === 1) {
      const hasFiles = await exists(q, 'study_source_files');
      const hasPages = await exists(q, 'study_source_pages');
      if (hasFiles !== hasPages) throw new Error('Partial StudyC file schema; refusing to overwrite or repair it automatically');
      if (!hasFiles) await q.exec(STUDY_FILES_SQL);
      const fingerprint = await verifyFileSchema(q);
      await q.query('INSERT INTO studyc_schema_migrations(version,name,checksum,schema_fingerprint,adopted) VALUES(2,$1,$2,$3,$4)',
        [fileName, fileChecksum, fingerprint, hasFiles]);
      history = await readHistory(q);
    }
    const files = requireVersion(history[1], 2, fileName, fileChecksum);
    if (hash(await fileShape(q)) !== files.schema_fingerprint) throw new Error('StudyC migration history mismatch');
    if (history.length === 2) {
      const present: boolean[] = [];
      for (const table of ['study_generation_jobs','study_generation_attempts','study_generation_daily_budget']) present.push(await exists(q, table));
      if (present.some(Boolean) && !present.every(Boolean)) throw new Error('Partial StudyC generation schema');
      if (!present[0]) await q.exec(GENERATION_SCHEMA_SQL);
      const fingerprint = await verifyGenerationSchema(q);
      await q.query('INSERT INTO studyc_schema_migrations(version,name,checksum,schema_fingerprint,adopted) VALUES(3,$1,$2,$3,$4)',
        [generationName, generationChecksum, fingerprint, present[0]]);
      history = await readHistory(q);
    }
    const generations = requireVersion(history[2], 3, generationName, generationChecksum);
    if (hash(await generationShape(q, history.length >= 4)) !== generations.schema_fingerprint) throw new Error('StudyC generation schema drift detected');
    await migrateAdditions(q, history);
  }, 'studyc:schema-migrations');
}

export async function checkMigrations(db: Db): Promise<void> {
  await requireSharedIdentity(db);
  if (!await exists(db, 'studyc_schema_migrations')) throw new Error('StudyC migrations have not been applied');
  const history = await readHistory(db);
  const saved = requireVersion(history[0], 1, name, checksum);
  const files = requireVersion(history[1], 2, fileName, fileChecksum);
  const generations = requireVersion(history[2], 3, generationName, generationChecksum);
  if (history.length !== LEARNING_MIGRATIONS.at(-1)!.version) throw new Error('StudyC migration history mismatch');
  if (hash(await actualShape(db)) !== saved.schema_fingerprint || hash(await fileShape(db)) !== files.schema_fingerprint
    || hash(await generationShape(db, true)) !== generations.schema_fingerprint) {
    throw new Error('StudyC schema drift detected');
  }
  for (const migration of LEARNING_MIGRATIONS) {
    const row = requireVersion(history[migration.version - 1], migration.version, migration.name, additionChecksum(migration));
    if (hash(await additionShape(db, migration)) !== row.schema_fingerprint) throw new Error(`StudyC learning schema drift detected (v${migration.version})`);
  }
}
