import {createHash,randomUUID} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {createApp} from '../src/api/app.js';
import type {Db} from '../src/db/db.js';
import {checkMigrations,migrate} from '../src/db/migrations.js';
import {GenerationStore} from '../src/generation/store.js';
import {DEFAULT_GENERATION_POLICY,NOT_SENT_USAGE,type ClaimedGeneration,type GenerationPolicy} from '../src/generation/types.js';
import {lettaProviderConfig} from '../src/letta/config.js';
import {LettaMappings} from '../src/letta/mappings.js';
import {TeachingMappings,assertCurrentTeachingInTransaction} from '../src/letta/teaching-mappings.js';
import {KnowledgeEvaluationService} from '../src/services/knowledge-evaluations.js';
import {readKnowledgeGuidance} from '../src/services/knowledge-teaching-context.js';
import {teachingToolData} from '../src/teaching/agent-contracts.js';
import {LearnerService,EMPTY_LEARNER_FIELDS} from '../src/services/learner.js';
import {CourseService} from '../src/services/courses.js';
import {LessonSessionService} from '../src/services/lesson-sessions.js';
import {createStudySet,createTextMaterial} from '../src/services/study-data.js';
import {EMPTY_LESSON_DRAFT,type LessonSessionView} from '../src/teaching/lesson-session-contracts.js';
import {dropAdditionsAfter,openTestDb} from './database.js';

describe('teaching queue, immutable scoped context and historical QA compatibility',()=>{
 let db:Db,user:string,other:string,set:string,otherSet:string,courseId:string,session:LessonSessionView,store:GenerationStore,lessons:LessonSessionService;
 const config=lettaProviderConfig('letta-teaching-v1');
 const build=(policy:Partial<GenerationPolicy>={},enabled=true)=>new GenerationStore(db,{...DEFAULT_GENERATION_POLICY,...policy},lettaProviderConfig(),{...(enabled?{lessonProviderConfig:config}:{})});
 const input=()=>({clientRequestId:randomUUID(),expectedSessionVersion:session.version});
 const path=(sid=session.id)=>`/v1/study/sets/${set}/lesson-sessions/${sid}/teaching-turns`;
 const csrf='t'.repeat(43),origin='https://study.clyna.ai';
 const app=()=>createApp(db,{releaseId:'teaching-store-test',rateLimitSecret:new TextEncoder().encode('teaching-test-rate-limit-secret00000'),generationStore:store,sessionFetch:async(_url,init)=>Response.json({userId:new Headers(init?.headers).get('cookie')?.split('=')[1],csrfToken:csrf})});
 const req=(url:string,method='GET',body?:unknown,who=user)=>app().request(url,{method,headers:{cookie:'__Host-planplan-session='+who,origin,'X-PlanPlan-Expected-User':who,'X-CSRF-Token':csrf,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const act=async(action:string,fields:Record<string,unknown>={})=>{session=(await lessons.act(user,set,session.id,{clientRequestId:randomUUID(),expectedVersion:session.version,stepId:session.currentStep!.id,action,...fields})).session;return session};
 const enqueue=()=>store.enqueueLessonTurn(user,set,session.id,input());
 beforeEach(async()=>{
  db=await openTestDb();const users=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id');user=users[0]!.id;other=users[1]!.id;
  set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'教学队列'})).studySet.id;
  otherSet=(await createStudySet(db,other,{clientRequestId:randomUUID(),title:'他人课堂'})).studySet.id;
  await new LearnerService(db).edit(user,{expectedVersion:0,fields:{...EMPTY_LEARNER_FIELDS,nickname:'孩子',parentDescription:'家长原话\n不能公开到任务列表'}});
  const courses=new CourseService(db);courseId=(await courses.create(user,set,{clientRequestId:randomUUID(),templateId:'segment-counting-v1',expectedLearnerVersion:1})).course.id;
  await courses.confirm(user,set,courseId,{clientRequestId:randomUUID(),expectedVersion:1});
  lessons=new LessonSessionService(db);session=(await lessons.start(user,set,courseId,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;store=build();
 },30000);
 afterEach(async()=>db.close());

 it('creates one real HTTP turn/job/reservation on concurrent replays without material or chat rows',async()=>{
  const body=input(),responses=await Promise.all([req(path(),'POST',body),req(path(),'POST',body)]);
  expect(responses.map(r=>r.status).sort()).toEqual([200,201]);const a=await responses[0]!.json(),b=await responses[1]!.json();expect(a.turn.id).toBe(b.turn.id);
  expect((await store.usage(user)).requests).toBe(1);
  for(const table of ['study_chat_threads','study_chat_turns','study_materials','study_letta_job_contexts'])expect(await db.query(`SELECT * FROM ${table}`)).toHaveLength(0);
  const [job]=await db.query<{kind:string;input_snapshot:{schemaVersion:number;sources:unknown[];teaching:{scope:{questionId:string};allowedHelp:{level:string}[]}}}>('SELECT * FROM study_generation_jobs WHERE id=$1',[a.turn.jobId]);
  expect(job).toMatchObject({kind:'lesson_turn',input_snapshot:{schemaVersion:4,sources:[],teaching:{scope:{questionId:'D01'},allowedHelp:[{level:'P'}]}}});
  expect(JSON.stringify(a)).not.toMatch(/parentDescription|不能公开|context_snapshot|snapshotSha256|parentReason|allowedHelp|teacher/);
  expect((await req(path()+'?learnerId='+randomUUID())).status).toBe(400);
 });
 it('rejects forged scope, stale versions, cross-account reads and generic endpoint bypasses',async()=>{
  const body=input();expect((await req(path(),'POST',{...body,learnerId:randomUUID()})).status).toBe(400);
  expect((await req(path(),'POST',{...body,expectedSessionVersion:2})).status).toBe(409);
  const {turn}=await enqueue();
  expect((await req(path()+'/'+turn.id,'GET',undefined,other)).status).toBe(404);
  await expect(store.get(other,otherSet,turn.jobId)).rejects.toMatchObject({code:'not_found'});
  await expect(store.get(user,set,turn.jobId)).rejects.toMatchObject({code:'not_found'});
  await expect(store.retry(user,set,turn.jobId,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'not_found'});
  await expect(store.cancel(user,set,turn.jobId)).rejects.toMatchObject({code:'not_found'});
  await expect(store.progress(user,set,turn.jobId)).rejects.toMatchObject({code:'not_found'});
  expect((await store.list(user,set,{limit:100})).items).toEqual([]);
  await expect(store.create(user,set,{clientRequestId:randomUUID(),kind:'lesson_turn',sources:[],config:{language:'zh-CN'}})).rejects.toMatchObject({code:'invalid_input'});
  expect((await store.usage(user)).requests).toBe(1);
 });
 it('freezes newest confirmed card separately from the original course/session and expires it on the next card edit',async()=>{
  const learners=new LearnerService(db);
  await learners.edit(user,{expectedVersion:1,fields:{...EMPTY_LEARNER_FIELDS,nickname:'新卡'}});
  const {turn}=await enqueue();const [frozen]=await db.query<{learner_card_version:number;context_snapshot:{learnerCard:{fields:{nickname:string}}}}>('SELECT * FROM study_lesson_agent_turns WHERE id=$1',[turn.id]);
  expect(frozen).toMatchObject({learner_card_version:2,context_snapshot:{learnerCard:{fields:{nickname:'新卡'}}}});
  expect((await lessons.get(user,set,session.id)).learnerCardVersion).toBe(1);
  const claim=(await store.claim())!;expect(claim).not.toBeNull();
  expect(await store.shouldCancel(claim)).toBe(false);
  await learners.edit(user,{expectedVersion:2,fields:{...EMPTY_LEARNER_FIELDS,nickname:'第三版'}});
  expect(await store.shouldCancel(claim)).toBe(true);expect(await store.renewLettaLease(claim)).toBe(false);
  await expect(new TeachingMappings(db).getFrozen(claim)).rejects.toMatchObject({code:'job_conflict'});
  await store.settle(claim,{status:'interrupted',result:null,errorCode:'test_stopped',usage:NOT_SENT_USAGE});
  await expect(store.retryLessonTurn(user,set,session.id,turn.id,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'job_conflict'});
 });
 it('opens only the next reviewed hint, blocks pending display, and eventually offers pause without invented teaching',async()=>{
  await act('request_help');await expect(enqueue()).rejects.toMatchObject({code:'job_conflict'});
  await act('ack_help',{deliveryId:session.delivery!.deliveryId});
  const first=await enqueue();let [frozen]=await db.query<{context_snapshot:{allowedHelp:{level:string;id:string}[];allowedActions:{type:string}[]}}>('SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1',[first.turn.id]);
  expect(frozen!.context_snapshot.allowedHelp).toMatchObject([{level:'E'}]);
  await store.cancelLessonTurn(user,set,session.id,first.turn.id);
  await act('request_help');await act('ack_help',{deliveryId:session.delivery!.deliveryId});
  const second=await enqueue();[frozen]=await db.query('SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1',[second.turn.id]);
  expect(frozen!.context_snapshot.allowedHelp).toEqual([]);expect(frozen!.context_snapshot.allowedActions).toContainEqual({type:'offer_pause'});expect(frozen!.context_snapshot.allowedActions.some(action=>action.type==='show_approved_help'||action.type==='offer_independent_try')).toBe(false);expect(frozen!.context_snapshot.allowedActions.some(action=>action.type==='schedule_practice')).toBe(true);
 });
 it('freezes verified states without waiting for the asynchronous projection and revokes a turn after another classroom answer',async()=>{
  const courses=new CourseService(db),otherCourse=(await courses.create(user,set,{clientRequestId:randomUUID(),templateId:'segment-counting-v1',expectedLearnerVersion:1})).course;
  await courses.confirm(user,set,otherCourse.id,{clientRequestId:randomUUID(),expectedVersion:1});
  const sibling=(await lessons.start(user,set,otherCourse.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  const {turn}=await enqueue(),claim=(await store.claim())!,context=claim.snapshot.teaching!,guidance=context.knowledgeContext!;
  expect(guidance.states.every(state=>state.status==='unknown')).toBe(true);
  expect((teachingToolData(context,'study_lesson_context',{}) as any).knowledgeContext.sourceDigest).toBe(guidance.sourceDigest);
  expect(context.evidence.currentQuestionExposure).toEqual({questionSeen:true,graphSeen:true});
  expect(context.allowedActions.some(action=>action.type==='offer_independent_try')).toBe(false);
  expect(context.allowedActions).toContainEqual({type:'schedule_practice',candidateId:guidance.candidates[0]!.id});
  expect(await db.query('SELECT * FROM study_knowledge_projections')).toHaveLength(0);
  // Projection work alone must not stale a frozen turn: the source digest owns validity.
  await new KnowledgeEvaluationService(db).rebuild(user);
  expect(await store.shouldCancel(claim)).toBe(false);
  await lessons.act(user,set,sibling.id,{clientRequestId:randomUUID(),expectedVersion:sibling.version,stepId:'D01',action:'submit',answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:'none',pairs:[{from:'A',to:'B'}]}});
  expect((await lessons.get(user,set,session.id)).version).toBe(context.scope.sessionVersion);
  const current=await readKnowledgeGuidance(db,user,context.scope.learnerId,{currentQuestionId:'D01'});
  expect(current.sourceDigest).not.toBe(guidance.sourceDigest);expect(current.mode).toBe('scaffold');
  expect(current.states.find(state=>state.knowledgeId==='studyc-count-segments')).toMatchObject({observedAttempts:1,status:'needs_practice'});
  expect(await store.shouldCancel(claim)).toBe(true);expect(await store.renewLettaLease(claim)).toBe(false);
  await expect(new TeachingMappings(db).getFrozen(claim)).rejects.toMatchObject({code:'job_conflict'});
  await store.settle(claim,{status:'interrupted',result:null,errorCode:'test_stopped',usage:NOT_SENT_USAGE});
  await expect(store.retryLessonTurn(user,set,session.id,turn.id,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'job_conflict'});
  // A newly frozen turn immediately uses the committed answer, even before projection refresh.
  const fresh=await enqueue(),[row]=await db.query<any>('SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1',[fresh.turn.id]);
  expect(row.context_snapshot.knowledgeContext.mode).toBe('scaffold');
  expect(row.context_snapshot.allowedActions.some((action:any)=>action.type==='offer_independent_try')).toBe(false);
  expect(row.context_snapshot.knowledgeContext.candidates[0].id).toMatch(/^segment.enumeration.scaffold/);
 });
 it('excludes the current first presentation but disables independent try after the same graph appears in another classroom',async()=>{
  const first=await enqueue(),[initial]=await db.query<any>('SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1',[first.turn.id]);
  expect(initial.context_snapshot.evidence.currentQuestionExposure).toEqual({questionSeen:false,graphSeen:false});
  expect(initial.context_snapshot.allowedActions).toContainEqual({type:'offer_independent_try'});
  await store.cancelLessonTurn(user,set,session.id,first.turn.id);
  const courses=new CourseService(db),other=(await courses.create(user,set,{clientRequestId:randomUUID(),templateId:'segment-counting-v1',expectedLearnerVersion:1})).course;
  await courses.confirm(user,set,other.id,{clientRequestId:randomUUID(),expectedVersion:1});
  await lessons.start(user,set,other.id,{clientRequestId:randomUUID(),expectedCourseVersion:1});
  const next=await enqueue(),[frozen]=await db.query<any>('SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1',[next.turn.id]);
  expect(frozen.context_snapshot.knowledgeContext.mode).toBe('observe');
  expect(frozen.context_snapshot.evidence.currentQuestionExposure).toEqual({questionSeen:true,graphSeen:true});
  expect(frozen.context_snapshot.allowedActions.some((action:any)=>action.type==='offer_independent_try')).toBe(false);
  expect(frozen.context_snapshot.allowedActions.map((action:any)=>action.type)).toEqual(expect.arrayContaining(['offer_pause','show_approved_help','schedule_practice']));
  expect(await db.query('SELECT id FROM study_lesson_attempts')).toHaveLength(0);
 });
 it('reserves under the existing budget and makes failed reservation atomic',async()=>{
  store=build({userDailyTokens:10});await expect(enqueue()).rejects.toMatchObject({code:'quota_exceeded'});
  expect(await db.query('SELECT * FROM study_generation_jobs')).toHaveLength(0);expect(await db.query('SELECT * FROM study_teaching_agent_bindings')).toHaveLength(0);
  expect((await store.usage(user)).requests).toBe(0);
 });
 it('rolls back a failed frozen-turn write together with its queued job, attempt and budget reservation',async()=>{
  const failing:Db={query:db.query.bind(db),exec:db.exec.bind(db),close:db.close.bind(db),tx:(fn,key)=>db.tx(q=>fn({...q,query:async<T>(sql:string,params?:unknown[]):Promise<T[]>=>{if(sql.startsWith('INSERT INTO study_lesson_agent_turns'))throw Error('synthetic frozen turn failure');return q.query<T>(sql,params)}}),key)};
  const isolated=new GenerationStore(failing,DEFAULT_GENERATION_POLICY,lettaProviderConfig(),{lessonProviderConfig:config});
  await expect(isolated.enqueueLessonTurn(user,set,session.id,input())).rejects.toThrow('synthetic frozen turn failure');
  for(const table of ['study_generation_jobs','study_generation_attempts','study_generation_daily_budget','study_lesson_agent_turns','study_teaching_agent_bindings'])expect(await db.query(`SELECT * FROM ${table}`)).toHaveLength(0);
 });
 it('keeps one user concurrency slot across material QA and lesson work',async()=>{
  const material=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'QA',body:'一份原文。'})).material;
  const qa=await store.create(user,set,{clientRequestId:randomUUID(),kind:'study_outline',sources:[{materialId:material.id,version:1}],config:{language:'zh-CN',pointCount:1}});
  const teaching=await enqueue(),claim=(await store.claim())!;expect(claim.jobId).toBe(qa.job.id);expect(await store.claim()).toBeNull();
  await store.settle(claim,{status:'failed',result:null,errorCode:'test_failure',usage:NOT_SENT_USAGE});
  expect((await store.claim())!.jobId).toBe(teaching.turn.jobId);
 });
 it('keeps exact retry routing and original snapshot, and rejects stale class retries before budget use',async()=>{
  const {turn}=await enqueue(),claim=(await store.claim())!;
  await store.settle(claim,{status:'failed',result:null,errorCode:'synthetic',usage:NOT_SENT_USAGE});
  const request={clientRequestId:randomUUID()},results=await Promise.all([store.retryLessonTurn(user,set,session.id,turn.id,request),store.retryLessonTurn(user,set,session.id,turn.id,request)]);
  expect(results.map(r=>r.replayed).sort()).toEqual([false,true]);expect((await store.usage(user)).requests).toBe(2);
  const retried=(await store.claim())!;expect(retried.providerConfig).toEqual(config);expect(retried.snapshot).toEqual(claim.snapshot);
  await store.settle(retried,{status:'failed',result:null,errorCode:'synthetic',usage:NOT_SENT_USAGE});
  await act('pause',{draft:null});await expect(store.retryLessonTurn(user,set,session.id,turn.id,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'job_conflict'});
  expect((await store.usage(user)).requests).toBe(2);
 });
 it('discards queued stale steps and refunds only never-sent tokens',async()=>{
  const {turn}=await enqueue();await act('skip',{draft:null});expect(await store.claim()).toBeNull();
  expect((await store.getLessonTurn(user,set,session.id,turn.id)).turn).toMatchObject({status:'failed',disposition:'discarded',errorCode:'lesson_context_stale'});
  expect((await store.usage(user)).tokens).toBe(0);
 });
 it('uses an independent immutable AgentBinding and teaching submission with no fake chat context',async()=>{
  await enqueue();const claim=(await store.claim())!,mappings=new TeachingMappings(db),frozen=await mappings.getFrozen(claim);
  const qa=new LettaMappings(db),runtime=await qa.ensureRuntime(user);await qa.bindAgent(user,runtime.id,'qa-canonical');
  const binding=await mappings.ensureBinding(user,frozen.learner_id,frozen.epoch);
  await expect(mappings.bindAgent(user,binding.id,'qa-canonical')).rejects.toMatchObject({code:'job_conflict'});
  await mappings.bindAgent(user,binding.id,'teaching-canonical');await expect(mappings.bindAgent(user,binding.id,'other')).rejects.toMatchObject({code:'job_conflict'});
  const context=await mappings.ensureConversation(claim);await mappings.bindConversation(user,context.id,'teaching-conversation');
  const a=await mappings.intent(claim,context.id),b=await mappings.intent(claim,context.id);expect(a.replayed).toBe(false);expect(b.replayed).toBe(true);expect(a.submission.id).toBe(b.submission.id);
  expect(a.submission).toMatchObject({execution_kind:'teaching',conversation_id:null,source_scope_sha256:null,teaching_conversation_id:context.id,teaching_context_sha256:frozen.context_sha256});
  await assertCurrentTeachingInTransaction(db,claim,a.submission.id,new Date());
  await act('pause',{draft:null});await expect(assertCurrentTeachingInTransaction(db,claim,a.submission.id,new Date())).rejects.toMatchObject({code:'job_conflict'});
  await db.query("UPDATE study_teaching_conversations SET active=false,status='retired' WHERE id=$1",[context.id]);
  await expect(db.query("UPDATE study_teaching_conversations SET active=true,status='ready' WHERE id=$1",[context.id])).rejects.toThrow(/terminal/);
  await db.query("UPDATE study_teaching_agent_bindings SET status='retired' WHERE id=$1",[binding.id]);
  await expect(db.query("UPDATE study_teaching_agent_bindings SET status='ready' WHERE id=$1",[binding.id])).rejects.toThrow(/terminal/);
 });
 it('allows ready teaching transport before QA creation while database guards reject cross-role IDs and snapshot rewrites',async()=>{
  const {turn}=await enqueue(),[binding]=await db.query<{id:string;runtime_id:string}>('SELECT * FROM study_teaching_agent_bindings');
  await db.query("UPDATE study_letta_runtimes SET status='ready' WHERE id=$1",[binding!.runtime_id]);
  await db.query("UPDATE study_teaching_agent_bindings SET external_agent_id='teaching-canonical',status='ready' WHERE id=$1",[binding!.id]);
  await expect(db.query("UPDATE study_letta_runtimes SET external_agent_id='teaching-canonical' WHERE id=$1",[binding!.runtime_id])).rejects.toThrow(/must differ/);
  await expect(db.query("UPDATE study_lesson_agent_turns SET context_snapshot='{}' WHERE id=$1",[turn.id])).rejects.toThrow(/immutable/);
  await expect(db.query("UPDATE study_teaching_agent_bindings SET learner_id=$2 WHERE id=$1",[binding!.id,randomUUID()])).rejects.toThrow(/immutable/);
  await db.query("UPDATE study_lesson_agent_turns SET disposition='discarded' WHERE id=$1",[turn.id]);await expect(db.query("UPDATE study_lesson_agent_turns SET disposition='active' WHERE id=$1",[turn.id])).rejects.toThrow(/terminal/);
 });
 it('enforces disabled-new-request semantics but keeps history replay and cancellation available',async()=>{
  const body=input(),created=await store.enqueueLessonTurn(user,set,session.id,body);store=build({},false);expect(store.usesLettaTeaching()).toBe(false);
  expect((await store.enqueueLessonTurn(user,set,session.id,body)).turn.id).toBe(created.turn.id);
  await expect(enqueue()).rejects.toMatchObject({code:'service_unavailable'});
  expect((await store.cancelLessonTurn(user,set,session.id,created.turn.id)).turn.status).toBe('cancelled');
  expect((await store.listLessonTurns(user,set,session.id)).items).toHaveLength(1);
 });
 it('cancels teaching jobs during memory reset and rejects old-epoch retries without dropping accounting history',async()=>{
  const {turn}=await enqueue();await db.tx(async q=>{
   await q.query("UPDATE study_memory_epochs SET state='revoked' WHERE user_id=$1 AND epoch=1",[user]);await q.query("INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,2,'active')",[user]);
   await store.cancelMemoryInTransaction(q,user,2);
  },'studyc:generations');
  expect((await store.getLessonTurn(user,set,session.id,turn.id)).turn.status).toBe('cancelled');
  await expect(store.retryLessonTurn(user,set,session.id,turn.id,{clientRequestId:randomUUID()})).rejects.toMatchObject({code:'job_conflict'});
  expect((await store.usage(user)).requests).toBe(1);expect((await store.usage(user)).tokens).toBe(0);
 });
 it('upgrades a genuine v34 registry without changing old fingerprints, and detects new mapping or guard drift',async()=>{
  await dropAdditionsAfter(db,34);const before=await db.query('SELECT version,checksum,schema_fingerprint FROM studyc_schema_migrations ORDER BY version');
  await migrate(db);await migrate(db);await checkMigrations(db);expect(await db.query('SELECT version,checksum,schema_fingerprint FROM studyc_schema_migrations WHERE version<=34 ORDER BY version')).toEqual(before);
  await db.exec('ALTER TABLE study_teaching_agent_bindings ADD COLUMN bypass text');await expect(checkMigrations(db)).rejects.toThrow(/drift/);
 });
});
