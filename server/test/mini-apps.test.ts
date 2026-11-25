import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Db } from '../src/db/db.js';
import { checkMigrations, migrate, LEARNING_MIGRATIONS } from '../src/db/migrations.js';
import { GenerationStore } from '../src/generation/store.js';
import { DEFAULT_GENERATION_POLICY, GenerationError, UNKNOWN_USAGE, type GenerationProviderConfig } from '../src/generation/types.js';
import { validateMiniAppOutput } from '../src/generation/mini-app.js';
import { ExperienceService } from '../src/services/experiences.js';
import { MiniAppService } from '../src/services/mini-apps.js';
import { createStudySet, createTextMaterial, updateTextMaterial } from '../src/services/study-data.js';
import { registerMiniAppRoutes } from '../src/api/mini-apps.js';
import type { StudyEnv } from '../src/api/auth.js';
import { SharedRateLimiter } from '../src/runtime/rate-limit.js';
import { DomainError } from '../src/services/errors.js';
import { dropAdditionsAfter, openTestDb } from './database.js';

const body = '主动回忆是先独立尝试从记忆中找出知识，再查看原文检查差异。间隔复习是在不同时间重新尝试回忆。';
const provider: GenerationProviderConfig = {provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'fixture/model',outputMode:'compact',maxOutputTokens:4096,timeoutMs:1000,providerOnly:[]};
describe('declarative Mini App jobs and immutable materialized versions', () => {
  let db: Db, generations: GenerationStore, service: MiniAppService, user: string, bob: string, set: string, other: string, app: string, material: string;
  beforeAll(async () => { db = await openTestDb(); }, 30000);
  afterAll(async () => { await db?.close(); });
  beforeEach(async () => {
    await db.query("UPDATE study_generation_attempts SET status='cancelled',finished_at=now(),lease_token=NULL,lease_expires_at=NULL WHERE status IN ('queued','running')");
    await db.query("UPDATE study_generation_jobs SET status='cancelled',result=NULL WHERE status IN ('queued','running')");
    const users = await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id');
    user = users[0]!.id; bob = (await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id'))[0]!.id;
    set = (await createStudySet(db,user,{clientRequestId:randomUUID(),title:'学习方法'})).studySet.id;
    other = (await createStudySet(db,user,{clientRequestId:randomUUID(),title:'其他学习集'})).studySet.id;
    material = (await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'真实资料',body})).material.id;
    app = (await new ExperienceService(db).create(user,{clientRequestId:randomUUID(),kind:'app',studySetId:set,title:'我的学习应用',sourceMaterialIds:[material],data:{template:'notes',description:'生成学习工具'}})).record.id;
    generations = new GenerationStore(db,DEFAULT_GENERATION_POLICY,provider);
    service = new MiniAppService(db,generations);
  });
  const request = (baseVersion: number|null = null) => ({clientRequestId:randomUUID(),request:'做一个回忆练习，包含一张翻面卡和一个计时器。',language:'zh-CN',theme:'cream',font:'serif',baseVersion,sources:[{materialId:material,version:1}]});
  const rawResult = (title = '回忆练习') => ({title,blocks:[
    {id:'b1',type:'flipcard',heading:'独立回忆',front:'什么是主动回忆？',back:'先从记忆中尝试，再检查原文。',citations:[{sourceId:'s1',quote:body}]},
    {id:'b2',type:'timer',heading:'专注练习',minutes:5},
  ]});
  async function succeed(title = '回忆练习') {
    const claim = await generations.claim(); expect(claim).not.toBeNull();
    const result = validateMiniAppOutput(JSON.stringify(rawResult(title)),claim!.snapshot);
    await generations.settle(claim!,{status:'succeeded',result,errorCode:null,usage:UNKNOWN_USAGE});
    return claim!;
  }
  async function saved() {
    const created = await service.createBuild(user,set,app,request()); await succeed();
    return service.saveVersion(user,set,app,{jobId:created.build.jobId});
  }

  it('creates actual queued jobs with original routing/source snapshots and replays without new quota', async () => {
    const input = request(), first = await service.createBuild(user,set,app,input);
    expect(first.build.job.kind).toBe('mini_app'); expect(first.build.job.status).toBe('queued'); expect(first.build.savedVersion).toBeNull();
    expect(first.build.job.providerConfig).toEqual(provider);
    expect(first.build.job.inputSnapshot!.sources[0]!.body).toBe(body);
    await updateTextMaterial(db,user,set,material,{version:1,body:'资料之后已经改动。'});
    const replay = await service.createBuild(user,set,app,input);
    expect(replay.replayed).toBe(true); expect(replay.build.jobId).toBe(first.build.jobId);
    expect(replay.build.job.inputSnapshot).toEqual(first.build.job.inputSnapshot);
    expect((await generations.usage(user)).requests).toBe(1);
    await expect(service.createBuild(user,set,app,{...input,request:'改变了请求'})).rejects.toMatchObject({code:'idempotency_conflict'});
    await expect(service.createBuild(user,set,app,request())).rejects.toMatchObject({code:'version_conflict'});
  });
  it('requires real owned set-bound apps and explicitly selected current sources before charging quota', async () => {
    await expect(service.createBuild(bob,set,app,request())).rejects.toMatchObject({code:'not_found'});
    await expect(service.createBuild(user,other,app,request())).rejects.toMatchObject({code:'not_found'});
    const global = (await new ExperienceService(db).create(user,{clientRequestId:randomUUID(),kind:'app',title:'旧全局模板',data:{template:'timer',description:'专注'}})).record;
    await expect(service.createBuild(user,set,global.id,request())).rejects.toMatchObject({code:'not_found'});
    await expect(service.createBuild(user,set,app,{...request(),sources:[]})).rejects.toThrow();
    await expect(service.createBuild(user,set,app,{...request(),sources:[{materialId:randomUUID(),version:1}]})).rejects.toMatchObject({code:'not_found'});
    await expect(service.createBuild(user,set,app,{...request(),baseDocument:{script:'bad'}})).rejects.toThrow();
    expect((await generations.usage(user)).requests).toBe(0);
  });
  it('binds idempotent generation intent to the app even when the model inputs otherwise match', async () => {
    const second = (await new ExperienceService(db).create(user,{clientRequestId:randomUUID(),kind:'app',studySetId:set,title:'第二应用',data:{template:'notes',description:''}})).record;
    const input=request(),first=await service.createBuild(user,set,app,input);
    await expect(service.createBuild(user,set,second.id,input)).rejects.toMatchObject({code:'idempotency_conflict'});
    expect((await service.listBuilds(user,set,app)).items[0]!.jobId).toBe(first.build.jobId);
    expect((await service.listBuilds(user,set,second.id)).items).toEqual([]);
  });
  it('does not materialize queued or failed candidates and exposes provider 429 before exact retry', async () => {
    const build=(await service.createBuild(user,set,app,request())).build;
    await expect(service.saveVersion(user,set,app,{jobId:build.jobId})).rejects.toMatchObject({code:'job_conflict'});
    const claim=(await generations.claim())!;
    await generations.settle(claim,{status:'failed',result:null,errorCode:'provider_rate_limited',usage:UNKNOWN_USAGE});
    expect((await service.getBuild(user,set,app,build.jobId)).job.errorCode).toBe('provider_rate_limited');
    await expect(service.saveVersion(user,set,app,{jobId:build.jobId})).rejects.toMatchObject({code:'job_conflict'});
    const retry={clientRequestId:randomUUID()};await generations.retry(user,set,build.jobId,retry);await generations.retry(user,set,build.jobId,retry);
    await succeed();const result=await service.saveVersion(user,set,app,{jobId:build.jobId});
    expect(result.version.version).toBe(1);expect((await generations.get(user,set,build.jobId)).attemptCount).toBe(2);
  });
  it('rejects cancelled late results and never creates a saved version from them', async () => {
    const build=(await service.createBuild(user,set,app,request())).build,claim=(await generations.claim())!;
    await generations.cancel(user,set,build.jobId);
    await generations.settle(claim,{status:'succeeded',result:validateMiniAppOutput(JSON.stringify(rawResult()),claim.snapshot),errorCode:null,usage:UNKNOWN_USAGE});
    expect((await service.getBuild(user,set,app,build.jobId)).job.status).toBe('cancelled');
    await expect(service.saveVersion(user,set,app,{jobId:build.jobId})).rejects.toMatchObject({code:'job_conflict'});
    expect((await service.listVersions(user,set,app)).items).toEqual([]);
  });
  it('blocks new generic retries for archived apps without reserving quota but permits cancellation', async () => {
    const build=(await service.createBuild(user,set,app,request())).build,experiences=new ExperienceService(db);
    await generations.cancel(user,set,build.jobId);
    const archived=await experiences.archive(user,app,{version:1});
    const before=await generations.usage(user);
    await expect(generations.retry(user,set,build.jobId,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'not_found'});
    expect(await generations.usage(user)).toEqual(before);
    const restored=await experiences.archive(user,app,{version:archived.version},true);
    const retry={clientRequestId:randomUUID()};await generations.retry(user,set,build.jobId,retry);
    await experiences.archive(user,app,{version:restored.version});
    const afterRetry=await generations.usage(user);
    expect((await generations.retry(user,set,build.jobId,retry)).replayed).toBe(true);
    expect(await generations.usage(user)).toEqual(afterRetry);
    expect((await generations.cancel(user,set,build.jobId)).status).toBe('cancelled');
  });
  it('rejects forged canonical citation metadata at settle and independently on materialization', async () => {
    const first=(await service.createBuild(user,set,app,request())).build,claim=(await generations.claim())!;
    const forged=JSON.parse(JSON.stringify(validateMiniAppOutput(JSON.stringify(rawResult()),claim.snapshot)));
    forged.blocks[0].citations[0].start+=1;forged.blocks[0].citations[0].end+=1;
    await generations.settle(claim,{status:'succeeded',result:forged,errorCode:null,usage:UNKNOWN_USAGE});
    expect((await service.getBuild(user,set,app,first.jobId)).job).toMatchObject({status:'failed',errorCode:'invalid_output',result:null});
    await expect(service.saveVersion(user,set,app,{jobId:first.jobId})).rejects.toMatchObject({code:'job_conflict'});
    const second=(await service.createBuild(user,set,app,request())).build;await succeed();
    const job=await generations.get(user,set,second.jobId),corrupt=JSON.parse(JSON.stringify(job.result));
    corrupt.blocks[0].citations[0].version=99;
    await db.query('UPDATE study_generation_jobs SET result=$2::jsonb WHERE id=$1',[second.jobId,JSON.stringify(corrupt)]);
    await expect(service.saveVersion(user,set,app,{jobId:second.jobId})).rejects.toMatchObject({code:'invalid_input'});
    expect((await service.listVersions(user,set,app)).items).toEqual([]);
  });
  it('saves one immutable version under concurrent response retries and retains its original sources', async () => {
    const build=(await service.createBuild(user,set,app,request())).build;await succeed();
    await updateTextMaterial(db,user,set,material,{version:1,body:'之后的来源版本'});
    const results=await Promise.all([service.saveVersion(user,set,app,{jobId:build.jobId}),service.saveVersion(user,set,app,{jobId:build.jobId})]);
    expect(results.map(row=>row.version.version)).toEqual([1,1]);expect(results.filter(row=>row.replayed)).toHaveLength(1);
    const detail=await service.getVersion(user,set,app,1);expect(detail.sourceSnapshots[0]!.body).toBe(body);expect(detail.sourceSnapshots[0]!.version).toBe(1);
    await expect(db.query("UPDATE study_mini_app_versions SET definition='{}'::jsonb WHERE app_id=$1",[app])).rejects.toThrow(/immutable/);
    await expect(db.query('UPDATE study_mini_app_builds SET base_version=1 WHERE job_id=$1',[build.jobId])).rejects.toThrow(/immutable/);
    expect((await service.getBuild(user,set,app,build.jobId)).savedVersion).toBe(1);
  });
  it('loads the selected immutable base on the server and creates separate revised and forked versions', async () => {
    const first=await saved(),base=first.version.definition;
    const input={...request(1),request:'增加一个倒计时并改成青色。',theme:'teal'};
    const second=await service.createBuild(user,set,app,input);
    expect(second.build.job.config).toMatchObject({request:input.request,theme:'teal',baseDocument:base});
    await succeed('修订后的练习');const v2=await service.saveVersion(user,set,app,{jobId:second.build.jobId});
    expect(v2.version.version).toBe(2);expect(v2.version.baseVersion).toBe(1);expect(v2.version.definition.theme).toBe('teal');
    const third=await service.createBuild(user,set,app,{...request(1),request:'从第一版另作修改。'});await succeed('第一版的另一个修订');
    expect((await service.saveVersion(user,set,app,{jobId:third.build.jobId})).version).toMatchObject({version:3,baseVersion:1});
    expect((await service.getVersion(user,set,app,1)).definition).toEqual(base);
    expect((await service.listVersions(user,set,app)).items.map(row=>row.version)).toEqual([3,2,1]);
    await db.query('DELETE FROM users WHERE id=$1',[user]);
    expect(await db.query('SELECT job_id FROM study_mini_app_builds WHERE app_id=$1',[app])).toEqual([]);
    expect(await db.query('SELECT version FROM study_mini_app_versions WHERE app_id=$1',[app])).toEqual([]);
  });
  it('isolates builds, versions and cursors, including archived sets and inactive accounts', async () => {
    const first=await saved();
    await expect(service.getVersion(bob,set,app,1)).rejects.toMatchObject({code:'not_found'});
    await expect(service.getBuild(bob,set,app,first.version.jobId)).rejects.toMatchObject({code:'not_found'});
    await expect(service.listBuilds(user,set,app,{cursor:randomUUID()})).rejects.toMatchObject({code:'not_found'});
    await expect(service.listVersions(user,set,app,{cursor:'99'})).rejects.toMatchObject({code:'not_found'});
    await db.query('INSERT INTO study_set_lifecycle(study_set_id,user_id,version,deleted_at) VALUES($1,$2,1,now())',[set,user]);
    await expect(service.getVersion(user,set,app,1)).rejects.toMatchObject({code:'not_found'});
    await db.query('DELETE FROM study_set_lifecycle WHERE study_set_id=$1',[set]);await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[user]);
    await expect(service.getVersion(user,set,app,1)).rejects.toMatchObject({code:'unauthorized'});
  });
  it('enforces database ownership even for direct inserts using another app or base', async () => {
    const build=(await service.createBuild(user,set,app,request())).build;await succeed();
    const otherApp=(await new ExperienceService(db).create(user,{clientRequestId:randomUUID(),kind:'app',studySetId:other,title:'别的集',data:{template:'notes',description:''}})).record;
    await expect(db.query('INSERT INTO study_mini_app_versions(app_id,user_id,study_set_id,version,job_id,definition) VALUES($1,$2,$3,1,$4,$5::jsonb)',[otherApp.id,user,set,build.jobId,JSON.stringify((await generations.get(user,set,build.jobId)).result)])).rejects.toThrow(/ownership mismatch|generation mismatch|version must/);
    await expect(service.createBuild(user,set,app,request(1))).rejects.toMatchObject({code:'not_found'});
  });
  it('routes validate duplicate/unknown queries, IDs and caller-supplied fake definitions', async () => {
    const http=new Hono<StudyEnv>();http.use('*',async(c,next)=>{c.set('userId',user);await next();});
    http.onError((error,c)=>{const code=error instanceof GenerationError||error instanceof DomainError?error.code:'invalid_input';return c.json({error:{code}},code==='not_found'?404:400);});
    registerMiniAppRoutes(http,db,generations,new SharedRateLimiter(db,new Uint8Array(32).fill(3)));
    const root=`/v1/study/sets/${set}/apps/${app}`;
    expect((await http.request(root+'/builds?cursor=x&cursor=y')).status).toBe(400);
    expect((await http.request(root+'/versions?unknown=1')).status).toBe(400);
    expect((await http.request(root+'/versions/0')).status).toBe(400);
    const post=(path:string,value:unknown)=>http.request(root+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
    const created=await post('/builds',request());expect(created.status).toBe(202);
    const payload=await created.json() as {build:{jobId:string}};
    expect((await post('/versions',{jobId:payload.build.jobId,definition:{html:'fake'}})).status).toBe(400);
    const listed=await (await http.request(root+'/builds')).json() as {items:{job:Record<string,unknown>}[]};expect(listed.items[0]!.job).not.toHaveProperty('inputSnapshot');expect(listed.items[0]!.job.result).toBeNull();
  });
});

it('upgrades genuine v17 tables without rewriting any historical registry row or source', async () => {
  const db=await openTestDb();try{
    await dropAdditionsAfter(db,17);
    const history=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');
    const [user]=await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id');
    const set=(await createStudySet(db,user!.id,{clientRequestId:randomUUID(),title:'保留资料'})).studySet.id;
    const material=(await createTextMaterial(db,user!.id,set,{clientRequestId:randomUUID(),title:'迁移前笔记',body})).material;
    await migrate(db);await checkMigrations(db);await migrate(db);
    expect(await db.query('SELECT * FROM studyc_schema_migrations WHERE version<=17 ORDER BY version')).toEqual(history);
    expect((await db.query<{body:string}>('SELECT body FROM study_materials WHERE id=$1',[material.id]))[0]!.body).toBe(body);
    expect((await db.query<{version:number}>('SELECT max(version)::integer AS version FROM studyc_schema_migrations'))[0]!.version).toBe(LEARNING_MIGRATIONS.at(-1)!.version);
  }finally{await db.close();}
},30000);

it.each([
  'ALTER TABLE study_mini_app_versions DISABLE TRIGGER immutable_mini_app',
  'CREATE OR REPLACE FUNCTION studyc_mini_app_owner() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql',
  "ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check; ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','unreviewed_code'))",
])('fails closed for Mini App schema drift without rewriting registry: %s', async sql => {
  const db=await openTestDb();try{const history=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');await db.exec(sql);await expect(checkMigrations(db)).rejects.toThrow(/drift/);await expect(migrate(db)).rejects.toThrow(/drift/);expect(await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version')).toEqual(history);}finally{await db.close();}
},30000);

it('refuses an altered pre-v18 kind constraint instead of repairing it during the upgrade', async () => {
  const db=await openTestDb();try{
    await dropAdditionsAfter(db,17);
    await db.exec("ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check; ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','unreviewed_code'))");
    const history=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');
    await expect(migrate(db)).rejects.toThrow(/drift/);
    expect(await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version')).toEqual(history);
    expect(await db.query("SELECT to_regclass('study_mini_app_builds') AS table_name")).toEqual([{table_name:null}]);
  }finally{await db.close();}
},30000);
