import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,beforeEach,describe,it,expect} from 'vitest';
import type {Db} from '../src/db/db.js';
import {migrate,checkMigrations} from '../src/db/migrations.js';
import {createApp} from '../src/api/app.js';
import {GenerationStore} from '../src/generation/store.js';
import {DEFAULT_GENERATION_POLICY,UNKNOWN_USAGE,type GenerationProviderConfig} from '../src/generation/types.js';
import {validateAssignmentGradeOutput} from '../src/generation/assignment-grade.js';
import {AssignmentSubmissionService} from '../src/services/assignment-submissions.js';
import {ExperienceService} from '../src/services/experiences.js';
import {createStudySet,createTextMaterial,updateTextMaterial} from '../src/services/study-data.js';
import {dropAdditionsAfter,openTestDb} from './database.js';

const reference='主动回忆是先独立尝试从记忆中找出知识，再查看原文检查差异。间隔复习是在不同时间重新尝试回忆。';
const answer='我认为主动回忆是先闭卷尝试回忆，再查看原文，并将错漏放到下一轮复习。';
const rubric=[{id:'understanding',description:'说明主动回忆的主要步骤',maxPoints:70},{id:'application',description:'解释如何继续复习',maxPoints:30}];
const provider:GenerationProviderConfig={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'fixture/model',outputMode:'compact',maxOutputTokens:4096,timeoutMs:1000,providerOnly:[]};
const csrf='h'.repeat(43),origin='https://study.clyna.ai';
describe('immutable formal assignment submissions and real grading queue',()=>{
  let db:Db,store:GenerationStore,service:AssignmentSubmissionService,experiences:ExperienceService,user:string,bob:string,set:string,other:string,assignment:string,material:string;
  beforeAll(async()=>{db=await openTestDb();},30000);afterAll(async()=>{await db?.close();});
  beforeEach(async()=>{
    await db.query("UPDATE study_generation_attempts SET status='cancelled',finished_at=now(),lease_token=NULL,lease_expires_at=NULL WHERE status IN ('queued','running')");
    await db.query("UPDATE study_generation_jobs SET status='cancelled',result=NULL WHERE status IN ('queued','running')");
    const users=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id');user=users[0]!.id;bob=users[1]!.id;
    set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'学习方法'})).studySet.id;other=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'其他集'})).studySet.id;
    material=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'实际参考资料',body:reference})).material.id;
    experiences=new ExperienceService(db);assignment=(await experiences.create(user,{clientRequestId:randomUUID(),kind:'assignment',studySetId:set,title:'回忆方法作业',sourceMaterialIds:[material],data:{status:'draft',rubric:'原先的草稿标准',submission:answer}})).record.id;
    store=new GenerationStore(db,DEFAULT_GENERATION_POLICY,provider);service=new AssignmentSubmissionService(db,store);
  });
  const input=(expectedVersion=1)=>({clientRequestId:randomUUID(),expectedVersion,language:'zh-CN',rubric:structuredClone(rubric),sources:[{materialId:material,version:1}]});
  const rawGrade=(score=60)=>({items:[{id:'understanding',score,feedback:'已抓住回忆与核对步骤，还可以进一步说明差异如何处理。',submissionQuote:'先闭卷尝试回忆',citations:[{sourceId:'s1',quote:reference}]},{id:'application',score:25,feedback:'已描述将错漏放到下一轮，可进一步明确间隔。',submissionQuote:'将错漏放到下一轮复习',citations:[]}],summary:'依据这一次提交与固定评分标准给出的学习反馈。'});
  async function success(){const claim=(await store.claim())!;expect(claim).not.toBeNull();const result=validateAssignmentGradeOutput(JSON.stringify(rawGrade()),claim.snapshot);await store.settle(claim,{status:'succeeded',result,errorCode:null,usage:UNKNOWN_USAGE});return claim;}

  it('atomically freezes saved version, rubric and reference snapshots and replays after later edits',async()=>{
    const value=input(),created=await service.create(user,set,assignment,value);
    expect(created.submission).toMatchObject({body:answer,assignmentVersion:1,maxScore:100,totalScore:null,status:'queued'});
    expect(created.submission.rubric).toEqual(rubric);expect(created.submission.job.kind).toBe('assignment_grade');expect(created.submission.job.providerConfig).toEqual(provider);
    expect(created.submission.sourceSnapshots[0]!.body).toBe(reference);
    await experiences.edit(user,assignment,{version:1,title:'修改后的标题',data:{status:'draft',rubric:'另一个标准',submission:'后来的作答'}});
    await updateTextMaterial(db,user,set,material,{version:1,body:'后来的参考正文'});
    const replay=await service.create(user,set,assignment,value);expect(replay.replayed).toBe(true);expect(replay.submission.id).toBe(created.submission.id);expect(replay.submission.body).toBe(answer);expect(replay.submission.sourceSnapshots[0]!.body).toBe(reference);
    expect((await store.usage(user)).requests).toBe(1);
    await expect(service.create(user,set,assignment,{...value,rubric:[{id:'new',description:'新标准',maxPoints:100}]})).rejects.toMatchObject({code:'idempotency_conflict'});
  });
  it('requires an unchanged saved version, nonempty bounded answer and at least one owned usable source',async()=>{
    await expect(service.create(user,set,assignment,input(2))).rejects.toMatchObject({code:'version_conflict'});
    await expect(service.create(user,set,assignment,{...input(),sources:[]})).rejects.toThrow();
    await expect(service.create(user,set,assignment,{...input(),sources:[{materialId:randomUUID(),version:1}]})).rejects.toMatchObject({code:'not_found'});
    await experiences.edit(user,assignment,{version:1,data:{status:'draft',rubric:'',submission:' '}});
    await expect(service.create(user,set,assignment,input(2))).rejects.toMatchObject({code:'invalid_input'});
    await experiences.edit(user,assignment,{version:2,data:{status:'draft',rubric:'',submission:'学'.repeat(11000)}});
    await expect(service.create(user,set,assignment,input(3))).rejects.toMatchObject({code:'invalid_input'});
    expect((await store.usage(user)).requests).toBe(0);expect(await db.query('SELECT id FROM study_assignment_submissions WHERE assignment_id=$1',[assignment])).toEqual([]);
  });
  it('rejects client supplied body, score, snapshots and malformed rubric before reserving quota',async()=>{
    for(const changed of [{body:'客户端正文'},{score:100},{grade:{totalScore:100}},{sourceSnapshots:[]}])await expect(service.create(user,set,assignment,{...input(),...changed})).rejects.toThrow();
    for(const bad of [[],[{id:'x',description:'标准',maxPoints:0}],[{id:'x',description:'标准',maxPoints:101}],[{id:'x',description:'标准',maxPoints:10},{id:'x',description:'重复',maxPoints:10}]])await expect(service.create(user,set,assignment,{...input(),rubric:bad})).rejects.toThrow();
    expect((await store.usage(user)).requests).toBe(0);
  });
  it('returns actual per-item results and server totals only after a successful grading task',async()=>{
    const created=await service.create(user,set,assignment,input());await success();
    const detail=await service.get(user,set,assignment,created.submission.id);expect(detail).toMatchObject({status:'succeeded',totalScore:85,maxScore:100});
    expect(detail.job.result).toMatchObject({schemaVersion:1,totalScore:85,maxScore:100,items:[{id:'understanding',score:60},{id:'application',score:25}]});
    const first=(detail.job.result as any).items[0];expect(answer.slice(first.submissionEvidence.start,first.submissionEvidence.end)).toBe(first.submissionEvidence.quote);expect(first.citations[0].materialId).toBe(material);
    const list=await service.list(user,set,assignment);expect(list.items[0]).toMatchObject({id:detail.id,totalScore:85});expect(list.items[0]).not.toHaveProperty('body');expect(list.items[0]).not.toHaveProperty('job');
  });
  it('retains every formal submission and never overwrites its original body or grade',async()=>{
    const first=await service.create(user,set,assignment,input());await success();
    await experiences.edit(user,assignment,{version:1,data:{status:'draft',rubric:'另一个要求',submission:answer+'再补充一条说明。'}});
    const second=await service.create(user,set,assignment,input(2));
    expect(second.submission.id).not.toBe(first.submission.id);expect(second.submission.jobId).not.toBe(first.submission.jobId);
    expect((await service.get(user,set,assignment,first.submission.id)).body).toBe(answer);expect((await service.list(user,set,assignment)).items).toHaveLength(2);
    await expect(db.query("UPDATE study_assignment_submissions SET body='覆盖旧提交' WHERE id=$1",[first.submission.id])).rejects.toThrow(/immutable/);
    await expect(store.retry(user,set,first.submission.jobId,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'job_conflict'});
  });
  it('shows 429 as a failed result without a fabricated zero score and retries the same frozen submission',async()=>{
    const created=await service.create(user,set,assignment,input()),claim=(await store.claim())!;
    await store.settle(claim,{status:'failed',result:null,errorCode:'provider_rate_limited',usage:UNKNOWN_USAGE});
    expect(await service.get(user,set,assignment,created.submission.id)).toMatchObject({status:'failed',errorCode:'provider_rate_limited',totalScore:null});
    const retry={clientRequestId:randomUUID()};await store.retry(user,set,created.submission.jobId,retry);await store.retry(user,set,created.submission.jobId,retry);
    await success();expect(await service.get(user,set,assignment,created.submission.id)).toMatchObject({status:'succeeded',attemptCount:2,totalScore:85,body:answer});
  });
  it('fences cancelled late successes and forged scores or evidence',async()=>{
    const first=await service.create(user,set,assignment,input()),claim=(await store.claim())!;
    await store.cancel(user,set,first.submission.jobId);await store.settle(claim,{status:'succeeded',result:validateAssignmentGradeOutput(JSON.stringify(rawGrade()),claim.snapshot),errorCode:null,usage:UNKNOWN_USAGE});
    expect(await service.get(user,set,assignment,first.submission.id)).toMatchObject({status:'cancelled',totalScore:null});
    const second=await service.create(user,set,assignment,input()),secondClaim=(await store.claim())!;
    const forged:any=validateAssignmentGradeOutput(JSON.stringify(rawGrade()),secondClaim.snapshot);forged.totalScore=100;
    await store.settle(secondClaim,{status:'succeeded',result:forged,errorCode:null,usage:UNKNOWN_USAGE});
    expect(await service.get(user,set,assignment,second.submission.id)).toMatchObject({status:'failed',errorCode:'invalid_output',totalScore:null});
  });
  it('checks read-time grade integrity instead of presenting a corrupted stored total',async()=>{
    const created=await service.create(user,set,assignment,input());await success();const job=await store.get(user,set,created.submission.jobId),result:any=structuredClone(job.result);result.items[0].submissionEvidence.start+=1;
    await db.query('UPDATE study_generation_jobs SET result=$2::jsonb WHERE id=$1',[job.id,JSON.stringify(result)]);
    await expect(service.get(user,set,assignment,created.submission.id)).rejects.toMatchObject({code:'invalid_input'});
    await expect(service.list(user,set,assignment)).rejects.toMatchObject({code:'invalid_input'});
  });
  it('isolates accounts, learning sets and cursors while preserving data after recoverable archive',async()=>{
    const created=await service.create(user,set,assignment,input());
    await expect(service.get(bob,set,assignment,created.submission.id)).rejects.toMatchObject({code:'not_found'});
    await expect(service.list(user,other,assignment)).rejects.toMatchObject({code:'not_found'});
    await expect(service.list(user,set,assignment,{cursor:randomUUID()})).rejects.toMatchObject({code:'not_found'});
    const archived=await experiences.archive(user,assignment,{version:1});await expect(service.get(user,set,assignment,created.submission.id)).rejects.toMatchObject({code:'not_found'});
    const before=await store.usage(user);await store.cancel(user,set,created.submission.jobId);const afterCancel=await store.usage(user);
    await expect(store.retry(user,set,created.submission.jobId,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'not_found'});expect(await store.usage(user)).toEqual(afterCancel);expect(afterCancel.requests).toBe(before.requests);
    await experiences.archive(user,assignment,{version:archived.version},true);expect((await service.get(user,set,assignment,created.submission.id)).body).toBe(answer);
    await db.query('DELETE FROM users WHERE id=$1',[user]);expect(await db.query('SELECT id FROM study_assignment_submissions WHERE assignment_id=$1',[assignment])).toEqual([]);
  });
  it('uses identical intent on disabled-provider replay but never leaves a formal submission without a job',async()=>{
    const value=input(),created=await service.create(user,set,assignment,value),disabled=new AssignmentSubmissionService(db,new GenerationStore(db,DEFAULT_GENERATION_POLICY,null));
    expect((await disabled.create(user,set,assignment,value)).submission.id).toBe(created.submission.id);
    await expect(disabled.create(user,set,assignment,input())).rejects.toMatchObject({code:'service_unavailable'});
    expect((await service.list(user,set,assignment)).items).toHaveLength(1);
  });
  it('pages distinct formal submissions without treating unknown pagination as empty',async()=>{
    const manyStore=new GenerationStore(db,{...DEFAULT_GENERATION_POLICY,userDailyRequests:100},provider),many=new AssignmentSubmissionService(db,manyStore);
    for(let i=0;i<22;i++){const created=await many.create(user,set,assignment,input());await manyStore.cancel(user,set,created.submission.jobId);}
    const first=await many.list(user,set,assignment);expect(first.items).toHaveLength(20);expect(first.nextCursor).not.toBeNull();const second=await many.list(user,set,assignment,{cursor:first.nextCursor});expect(second.items).toHaveLength(2);expect(new Set([...first.items,...second.items].map(item=>item.id)).size).toBe(22);
  });
  it('keeps the shared Cookie/expected-account/CSRF and explicit method boundaries on new APIs',async()=>{
    const sessionFetch:typeof fetch=async(_url,init)=>{const id=(new Headers(init?.headers).get('cookie')??'').split('=')[1];const found=await db.query('SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL',[id]);return found.length?Response.json({userId:id,csrfToken:csrf}):new Response('{}',{status:401});};
    const http=createApp(db,{releaseId:'assignment-test',rateLimitSecret:new Uint8Array(32).fill(17),sessionFetch,generationStore:store});
    const root=`/v1/study/sets/${set}/assignments/${assignment}/submissions`,headers={cookie:`__Host-planplan-session=${user}`,origin,'X-PlanPlan-Expected-User':user,'X-CSRF-Token':csrf,'content-type':'application/json'};
    const post=(value:unknown,extra:Record<string,string>={})=>http.request(root,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(value)});
    expect((await http.request(root)).status).toBe(401);
    expect((await post(input(),{'X-CSRF-Token':'wrong'})).status).toBe(403);expect((await post(input(),{'X-PlanPlan-Expected-User':bob})).status).toBe(409);
    expect((await post({...input(),body:'fake'})).status).toBe(400);expect((await http.request(root+'?cursor=x&cursor=y',{headers})).status).toBe(400);
    const created=await post(input());expect(created.status).toBe(202);expect(created.headers.get('cache-control')).toBe('private, no-store');
    const data:any=await created.json();expect((await http.request(root+'/'+data.submission.id,{headers})).status).toBe(200);
    expect((await http.request(root+'/'+data.submission.id,{method:'PATCH',headers,body:'{}'})).status).toBe(405);
    expect((await http.request(root+'/'+randomUUID(),{headers})).status).toBe(404);
  });
});

it('appends v19 to a genuine v18 database without rewriting old registry rows or draft data',async()=>{
  const db=await openTestDb();try{
    await dropAdditionsAfter(db,18);const history=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');
    const [user]=await db.query<{id:string}>('INSERT INTO users DEFAULT VALUES RETURNING id');const set=(await createStudySet(db,user!.id,{clientRequestId:randomUUID(),title:'旧数据'})).studySet.id;
    const draft=(await new ExperienceService(db).create(user!.id,{clientRequestId:randomUUID(),kind:'assignment',studySetId:set,title:'保留草稿',data:{status:'draft',rubric:'已有标准',submission:answer}})).record;
    await migrate(db);await checkMigrations(db);await migrate(db);expect(await db.query('SELECT * FROM studyc_schema_migrations WHERE version<=18 ORDER BY version')).toEqual(history);expect((await new ExperienceService(db).get(user!.id,draft.id)).data.submission).toBe(answer);
  }finally{await db.close();}
},30000);

it.each([
  'ALTER TABLE study_assignment_submissions DISABLE TRIGGER immutable_assignment_submission',
  'CREATE OR REPLACE FUNCTION studyc_assignment_submission_owner() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql',
  "ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check; ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','assignment_grade','unreviewed'))",
])('refuses v19 drift without rewriting the migration registry: %s',async sql=>{
  const db=await openTestDb();try{const history=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');await db.exec(sql);await expect(checkMigrations(db)).rejects.toThrow(/drift/);await expect(migrate(db)).rejects.toThrow(/drift/);expect(await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version')).toEqual(history);}finally{await db.close();}
},30000);

it('does not mask pre-v19 kind drift or automatically repair it during upgrade',async()=>{
  const db=await openTestDb();try{await dropAdditionsAfter(db,18);await db.exec("ALTER TABLE study_generation_jobs DROP CONSTRAINT study_generation_jobs_kind_check; ALTER TABLE study_generation_jobs ADD CONSTRAINT study_generation_jobs_kind_check CHECK(kind IN ('study_outline','chat_answer','flashcards','quiz','study_note','mini_app','unreviewed'))");const history=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');await expect(migrate(db)).rejects.toThrow(/drift/);expect(await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version')).toEqual(history);expect(await db.query("SELECT to_regclass('study_assignment_submissions') AS table_name")).toEqual([{table_name:null}]);}finally{await db.close();}
},30000);
