import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db/db.js';
import { checkMigrations, migrate } from '../src/db/migrations.js';
import { GenerationStore } from '../src/generation/store.js';
import { DEFAULT_GENERATION_POLICY, type GenerationProviderConfig } from '../src/generation/types.js';
import { ExperienceService } from '../src/services/experiences.js';
import { MatchSessionService } from '../src/services/match-sessions.js';
import { createStudySet, createTextMaterial } from '../src/services/study-data.js';
import { dropAdditionsAfter, openTestDb } from './database.js';

const provider: GenerationProviderConfig = {provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'fixture/model',outputMode:'compact',maxOutputTokens:512,timeoutMs:1000,providerOnly:[]};
const registry = (db:Db, max=21) => db.query('SELECT * FROM studyc_schema_migrations WHERE version<=$1 ORDER BY version', [max]);
const currentKindDefinition = (db:Db) => db.query<{definition:string}>(`SELECT pg_get_constraintdef(oid,true) AS definition FROM pg_constraint
  WHERE conrelid=to_regclass('study_generation_jobs') AND conname='study_generation_jobs_kind_check'`);
const kinds19 = "'study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade'";

describe('v19 → v20 → v21 continuity migration fingerprints', () => {
  it('creates a fresh v21 database and verifies every historical fingerprint without rewriting identity', async () => {
    const db = await openTestDb({migrate:false});
    try {
      const identities = await db.query('SELECT * FROM users');
      await migrate(db); await checkMigrations(db);
      const before = await registry(db);
      expect(before.map(row => row.version)).toEqual(Array.from({length:21}, (_, index) => index+1));
      expect(await db.query("SELECT to_regclass('study_match_sessions') AS sessions,to_regclass('study_match_actions') AS actions,to_regclass('study_reading_builds') AS reading"))
        .toEqual([{sessions:'study_match_sessions',actions:'study_match_actions',reading:'study_reading_builds'}]);
      expect((await currentKindDefinition(db))[0]!.definition).toContain("'read_article'::text");
      await migrate(db); await checkMigrations(db);
      expect(await registry(db)).toEqual(before);
      expect(await db.query('SELECT * FROM users')).toEqual(identities);
      expect(await db.query("SELECT to_regclass('schema_migrations') AS shared_history")).toEqual([{shared_history:null}]);
    } finally { await db.close(); }
  },30000);

  it.each([19,20])('upgrades genuine v%i tables, preserves its registry and data, and accepts only the new reviewed reading kind', async baseline => {
    const db = await openTestDb();
    try {
      await dropAdditionsAfter(db,baseline);
      const history = await registry(db,baseline);
      expect(history).toHaveLength(baseline);
      expect((await currentKindDefinition(db))[0]!.definition).not.toContain('read_article');
      expect(await db.query("SELECT to_regclass('study_reading_builds') AS reading,to_regprocedure('studyc_reading_build_owner()') AS reading_guard"))
        .toEqual([{reading:null,reading_guard:null}]);
      const [owner] = await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id');
      const set = (await createStudySet(db,owner!.id,{clientRequestId:randomUUID(),title:'迁移前学习集'})).studySet;
      const material = (await createTextMaterial(db,owner!.id,set.id,{clientRequestId:randomUUID(),title:'已有资料',body:'主动回忆需要先独立尝试，再对照原文核对差异。'})).material;
      const generations = new GenerationStore(db,DEFAULT_GENERATION_POLICY,provider);
      const {job} = await generations.create(owner!.id,set.id,{clientRequestId:randomUUID(),kind:'study_outline',sources:[{materialId:material.id,version:1}],config:{language:'zh-CN',pointCount:1}});
      const before = {
        sets:await db.query('SELECT * FROM study_sets'),materials:await db.query('SELECT * FROM study_materials'),
        jobs:await db.query('SELECT * FROM study_generation_jobs'),attempts:await db.query('SELECT * FROM study_generation_attempts'),
      };
      if(baseline===20){
        const game = (await new ExperienceService(db).create(owner!.id,{clientRequestId:randomUUID(),kind:'game',studySetId:set.id,title:'迁移前的未完局',data:{mode:'matching',pairs:[{term:'回忆',definition:'先尝试找出答案'},{term:'核对',definition:'再检查原文差异'}]}})).record;
        const match = new MatchSessionService(db,{now:()=>new Date('2026-11-25T12:00:00.000Z')});
        const started = await match.start(owner!.id,set.id,game.id,{clientRequestId:randomUUID(),expectedGameVersion:game.version});
        if(!('cards' in started.session))throw new Error('Expected the actual Match deck');
        await match.action(owner!.id,set.id,game.id,started.session.id,{clientRequestId:randomUUID(),expectedVersion:1,cardId:started.session.cards[0]!.id});
      }
      const matchBefore = baseline===20 ? {sessions:await db.query('SELECT * FROM study_match_sessions'),actions:await db.query('SELECT * FROM study_match_actions')} : null;
      await migrate(db); await checkMigrations(db); await migrate(db);
      expect(await registry(db,baseline)).toEqual(history);
      expect((await registry(db)).at(-1)!.version).toBe(21);
      expect(await db.query('SELECT * FROM study_sets')).toEqual(before.sets);
      expect(await db.query('SELECT * FROM study_materials')).toEqual(before.materials);
      expect(await db.query('SELECT * FROM study_generation_jobs')).toEqual(before.jobs);
      expect(await db.query('SELECT * FROM study_generation_attempts')).toEqual(before.attempts);
      expect((await generations.get(owner!.id,set.id,job.id)).inputSnapshot!.sources[0]!.body).toBe(material.body);
      if(matchBefore){expect(await db.query('SELECT * FROM study_match_sessions')).toEqual(matchBefore.sessions);expect(await db.query('SELECT * FROM study_match_actions')).toEqual(matchBefore.actions);}
      const reading = await generations.create(owner!.id,set.id,{clientRequestId:randomUUID(),kind:'read_article',sources:[{materialId:material.id,version:1}],config:{language:'zh-CN',request:'解释这份资料',sectionCount:1}});
      expect(reading.job.kind).toBe('read_article'); expect(reading.job.status).toBe('queued');
      await checkMigrations(db);
    } finally { await db.close(); }
  },30000);

  it.each([19,20])('rejects kind drift at v%i before executing the next migration instead of repairing the old CHECK', async baseline => {
    const db = await openTestDb();
    try {
      await dropAdditionsAfter(db,baseline);
      await db.exec(`ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check;
        ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN (${kinds19},'unreviewed_kind'));`);
      const history = await registry(db), definition = await currentKindDefinition(db), newDDL:string[]=[];
      const watched:Db = {
        query:db.query.bind(db),exec:db.exec.bind(db),close:db.close.bind(db),
        tx:(fn,key)=>db.tx(q=>fn({query:q.query,exec:async sql=>{if(/CREATE TABLE study_(?:match_sessions|reading_builds)/.test(sql))newDDL.push(sql);await q.exec(sql);}}),key),
      };
      await expect(migrate(watched)).rejects.toThrow(/drift/);
      expect(newDDL).toEqual([]);
      expect(await registry(db)).toEqual(history); expect(await currentKindDefinition(db)).toEqual(definition);
      expect(await db.query("SELECT to_regclass('study_reading_builds') AS reading")).toEqual([{reading:null}]);
      if(baseline===19)expect(await db.query("SELECT to_regclass('study_match_sessions') AS sessions")).toEqual([{sessions:null}]);
    } finally { await db.close(); }
  },30000);

  it.each([
    ['reading owner body', 'CREATE OR REPLACE FUNCTION studyc_reading_build_owner() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql'],
    ['reading immutable body', 'CREATE OR REPLACE FUNCTION studyc_reading_build_immutable() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql'],
    ['reading function privileges', 'ALTER FUNCTION studyc_reading_build_owner() SECURITY DEFINER'],
    ['reading immutable trigger disabled', 'ALTER TABLE study_reading_builds DISABLE TRIGGER immutable_reading_build'],
    ['reading owner foreign key', 'ALTER TABLE study_reading_builds DROP CONSTRAINT study_reading_builds_study_set_id_user_id_fkey'],
    ['full current kind constraint', `ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check; ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN (${kinds19},'read_article','unreviewed_kind'))`],
    ['v20 receipt immutability', 'ALTER TABLE study_match_actions DISABLE TRIGGER immutable_match_receipt'],
  ])('fails closed for %s at v21 while retaining every registry row and the drift evidence', async (_name,sql) => {
    const db = await openTestDb();
    try {
      const before = await registry(db);
      await db.exec(sql);
      await expect(checkMigrations(db)).rejects.toThrow(/drift/);
      await expect(migrate(db)).rejects.toThrow(/drift/);
      expect(await registry(db)).toEqual(before);
      // Retrying the read-only check still fails: migrate must not silently
      // repair guards, accept a new unchecked kind, or rewrite fingerprints.
      await expect(checkMigrations(db)).rejects.toThrow(/drift/);
    } finally { await db.close(); }
  },30000);
});
