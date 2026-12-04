import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';
import { KnowledgePracticeService, scheduleKnowledgePracticeInTransaction } from '../src/services/knowledge-practices.js';
import { readKnowledgeGuidance } from '../src/services/knowledge-teaching-context.js';
import { readKnowledgeEvidence } from '../src/services/knowledge-evidence-source.js';
import { CourseService } from '../src/services/courses.js';
import { TrashService } from '../src/services/trash.js';
import { checkMigrations, migrate } from '../src/db/migrations.js';
import { LessonSessionService } from '../src/services/lesson-sessions.js';
import { LearnerService, EMPTY_LEARNER_FIELDS } from '../src/services/learner.js';
import { createStudySet } from '../src/services/study-data.js';
import { EMPTY_LESSON_DRAFT, type LessonSessionView } from '../src/teaching/lesson-session-contracts.js';
import { NOT_SENT_USAGE } from '../src/generation/types.js';
import { teachingFixture } from './letta-teaching-fixture.js';
import { openTestDb, dropAdditionsAfter } from './database.js';

const closes:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of closes.splice(0).reverse())await close();});
async function fixture(){
 const db=await openTestDb();closes.push(()=>db.close());
 const [u,o]=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id'),user=u!.id,other=o!.id;
 const set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'短练习'})).studySet.id;
 await new LearnerService(db).edit(user,{expectedVersion:0,fields:EMPTY_LEARNER_FIELDS});
 const courses=new CourseService(db),course=(await courses.create(user,set,{clientRequestId:randomUUID(),templateId:'segment-counting-v1',expectedLearnerVersion:1})).course;
 await courses.confirm(user,set,course.id,{clientRequestId:randomUUID(),expectedVersion:1});
 const lessons=new LessonSessionService(db),service=new KnowledgePracticeService(db);
 return{db,user,other,set,course,lessons,service};
}
const act=(f:{lessons:LessonSessionService;user:string;set:string},s:LessonSessionView,action:string,fields:Record<string,unknown>={})=>f.lessons.act(f.user,f.set,s.id,{clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,action,...fields}).then(r=>r.session);
const body=(list:Awaited<ReturnType<KnowledgePracticeService['list']>>)=>({clientRequestId:randomUUID(),sourceDigest:list.sourceDigest,candidateId:list.recommendations[0]!.id,adultAvailability:'present'});

describe('KS-003 owned, evidence-driven short classrooms',()=>{
 it('starts an actual short class idempotently, enforces reading access, and feeds answers back into knowledge state',async()=>{
  const f=await fixture(),standard=(await f.lessons.start(f.user,f.set,f.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  const list=await f.service.list(f.user),input=body(list);
  expect(list).toMatchObject({availability:'ready',adultRequired:true});expect(list.recommendations[0]!.questionIds).toEqual(['D02']);
  await expect(f.service.start(f.user,{...input,adultAvailability:'none'})).rejects.toMatchObject({code:'job_conflict'});
  expect(await f.db.query('SELECT id FROM study_knowledge_practices')).toHaveLength(0);
  const [a,b]=await Promise.all([f.service.start(f.user,input),f.service.start(f.user,input)]);
  expect(a.replayed).toBe(false);expect(b.replayed).toBe(true);expect(a.session.id).toBe(b.session.id);
  expect(a.session.practice).toMatchObject({id:a.practice.id,freshness:'fresh'});expect(a.session.currentStep!.id).toBe('D02');expect(a.session.stepCount).toBe(1);
  expect(await f.db.query('SELECT id FROM study_knowledge_practices')).toHaveLength(1);
  expect(await f.db.query('SELECT id FROM study_lesson_sessions WHERE path_version=3')).toHaveLength(1);
  await expect(f.service.start(f.user,{...input,adultAvailability:'start_only'})).rejects.toMatchObject({code:'idempotency_conflict'});
  let s=await act(f,a.session,'submit',{answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:'access_only',endpointIds:['E','G'],betweenIds:['F']}});
  s=await act(f,s,'next');expect(s.status).toBe('completed');
  const evidence=await readKnowledgeEvidence(f.db,f.user,s.learnerId);expect(evidence.excludedAttempts).toBe(0);expect(evidence.evidence).toHaveLength(2);
  const guidance=await readKnowledgeGuidance(f.db,f.user,s.learnerId);
  expect(guidance.states.find(e=>e.knowledgeId==='math-2a-u01-04')).toMatchObject({status:'needs_practice',independentSuccesses:1});
  expect((await f.service.list(f.user)).items[0]!.status).toBe('completed');
  expect((await f.lessons.get(f.user,f.set,standard.id)).version).toBe(1);
  expect(await f.db.query("SELECT id FROM study_courses WHERE status='confirmed'")).toHaveLength(1);
 });
 it('rejects a stale recommendation after another classroom answer and protects already-started classes',async()=>{
  const f=await fixture(),base=(await f.lessons.start(f.user,f.set,f.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  const old=body(await f.service.list(f.user));
  await act(f,base,'submit',{answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:'none',pairs:[{from:'A',to:'B'}]}});
  await expect(f.service.start(f.user,old)).rejects.toMatchObject({code:'version_conflict'});
  expect(await f.db.query('SELECT id FROM study_knowledge_practices')).toHaveLength(0);
  const started=await f.service.start(f.user,body(await f.service.list(f.user)));
  await expect(f.service.start(f.user,body(await f.service.list(f.user)))).rejects.toMatchObject({code:'job_conflict'});
  expect(await f.db.query('SELECT id FROM study_knowledge_practices')).toHaveLength(1);
  const resumed=await f.service.start(f.user,{clientRequestId:randomUUID()},started.practice.id);
  expect(resumed.replayed).toBe(true);expect(resumed.session.id).toBe(started.session.id);
 });
 it('requires owned server candidates and authenticated, bounded API requests',async()=>{
  const f=await fixture(),root='/v1/study/knowledge-practices',csrf='t'.repeat(43),list=await f.service.list(f.user),input=body(list);
  const app=createApp(f.db,{releaseId:'practice-tests',rateLimitSecret:new TextEncoder().encode('synthetic-practice-test-secret000000'),sessionFetch:async(_u,init)=>Response.json({userId:new Headers(init?.headers).get('cookie')?.split('=')[1],csrfToken:csrf})});
  const req=(path:string,method='GET',data?:unknown,user=f.user,token=csrf)=>app.request(path,{method,headers:{cookie:'__Host-planplan-session='+user,origin:'https://study.clyna.ai','X-PlanPlan-Expected-User':user,'X-CSRF-Token':token,'content-type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});
  expect((await req(root+'?learnerId='+randomUUID())).status).toBe(400);
  expect((await req(root,'DELETE')).status).toBe(405);
  expect((await req(root+'/start','POST',{...input,questionIds:['R02']})).status).toBe(400);
  expect((await req(root+'/start','POST',input,f.user,'')).status).toBe(403);
  expect((await req(root+'/start','POST',{...input,candidateId:'invented'})).status).toBe(400);
  const created=await req(root+'/start','POST',input);expect(created.status).toBe(201);const result=await created.json();
  expect((await req(root+'/start','POST',input)).status).toBe(200);
  await new LearnerService(f.db).edit(f.other,{expectedVersion:0,fields:EMPTY_LEARNER_FIELDS});
  expect((await req(root+'/'+result.practice.id+'/start','POST',{clientRequestId:randomUUID()},f.other)).status).toBe(404);
  expect((await f.service.list(f.other)).items).toEqual([]);
 });
 it('keeps saved plans immutable, prevents early review, and can start a saved plan exactly once',async()=>{
  const f=await fixture(),learner=(await f.db.query<{id:string}>('SELECT id FROM study_learners WHERE user_id=$1',[f.user]))[0]!.id;
  const guidance=await readKnowledgeGuidance(f.db,f.user,learner),future=new Date(Date.now()+86400000).toISOString();
  // Trusted policy fixture: only the clock/candidate changes, never a public API override.
  guidance.candidates[0]!.notBefore=future;guidance.candidates[0]!.kind='review';guidance.candidates[0]!.questionIds=['R02'];guidance.candidates[0]!.knowledgeId='studyc-count-segments';guidance.candidates[0]!.criterionIds=['enumeration.coverage'];
  const id=await f.db.tx(q=>scheduleKnowledgePracticeInTransaction(q,{user:f.user,learner,studySetId:f.set,courseId:f.course.id,sourceSessionId:null,sourceKey:'test-review',source:'agent',guidance,candidateId:guidance.candidates[0]!.id}));
  await expect(f.db.query("UPDATE study_knowledge_practices SET candidate='{}' WHERE id=$1",[id])).rejects.toThrow();
  await expect(f.service.start(f.user,{clientRequestId:randomUUID(),adultAvailability:'present'},id)).rejects.toMatchObject({code:'job_conflict'});
  const after=new KnowledgePracticeService(f.db,()=>new Date(Date.parse(future)+1000));
  const result=await after.start(f.user,{clientRequestId:randomUUID(),adultAvailability:'present'},id);
  expect(result.replayed).toBe(false);expect(result.session.currentStep!.id).toBe('R02');
 });
 it('reclassifies a later short-class assessment when its diagram was shown in another classroom',async()=>{
  const f=await fixture(),base=(await f.lessons.start(f.user,f.set,f.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  const guidance=await readKnowledgeGuidance(f.db,f.user,base.learnerId);
  guidance.candidates[0]!.questionIds=['D04','I01'];guidance.candidates[0]!.knowledgeId='studyc-count-segments';guidance.candidates[0]!.criterionIds=['enumeration.coverage'];
  const id=await f.db.tx(q=>scheduleKnowledgePracticeInTransaction(q,{user:f.user,learner:base.learnerId,studySetId:f.set,courseId:f.course.id,sourceSessionId:null,sourceKey:'reclassify',source:'agent',guidance,candidateId:guidance.candidates[0]!.id}));
  let short=(await f.service.start(f.user,{clientRequestId:randomUUID(),adultAvailability:'present'},id)).session;
  let other=base;while(other.currentStep!.id!=='I01')other=await act(f,other,'skip',{draft:null});
  short=await act(f,short,'skip',{draft:null});expect(short.currentStep!.id).toBe('I01');expect(short.currentStep!.kind).toBe('practice');
  expect(await f.db.query("SELECT id FROM study_lesson_events WHERE session_id=$1 AND kind='assessment_reclassified'",[short.id])).toHaveLength(1);
 });
 it('preserves v41 classroom evidence across upgrade and detects altered practice guards',async()=>{
  const f=await fixture(),base=(await f.lessons.start(f.user,f.set,f.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  await act(f,base,'submit',{answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:'none',pairs:[{from:'A',to:'B'}]}});
  const answers=await f.db.query('SELECT * FROM study_lesson_attempts'),events=await f.db.query('SELECT * FROM study_lesson_events ORDER BY sequence');
  await dropAdditionsAfter(f.db,41);await migrate(f.db);await checkMigrations(f.db);
  expect(await f.db.query('SELECT * FROM study_lesson_attempts')).toEqual(answers);expect(await f.db.query('SELECT * FROM study_lesson_events ORDER BY sequence')).toEqual(events);
  await f.db.exec('DROP INDEX lesson_one_open_practice');await expect(checkMigrations(f.db)).rejects.toThrow(/drift/);
 });
 it('keeps an unfinished short class reachable and permits recycling after completion',async()=>{
  const f=await fixture(),start=await f.service.start(f.user,body(await f.service.list(f.user))),trash=new TrashService(f.db);
  await expect(trash.change(f.user,f.set,{clientRequestId:randomUUID(),version:0,deleted:true})).rejects.toMatchObject({code:'job_conflict',message:expect.stringContaining('未完成的短练习')});
  expect((await f.service.list(f.user)).items[0]!.status).toBe('started');
  const done=await act(f,start.session,'skip',{draft:null});expect(done.status).toBe('completed');
  await trash.change(f.user,f.set,{clientRequestId:randomUUID(),version:0,deleted:true});
  expect((await f.service.list(f.user)).items).toHaveLength(0);
 });
});

describe('KS-003 committed Agent decisions create actions, not model-authored tasks',()=>{
 async function setup(type:'schedule_practice'|'offer_independent_try'){
  const f=await teachingFixture();closes.push(()=>f.db.close());
  const context=f.claim.snapshot.teaching!,action=type==='schedule_practice'?{type,candidateId:context.knowledgeContext!.candidates[0]!.id}:{type};
  const outcome={status:'succeeded' as const,result:{schemaVersion:1 as const,action,parentReason:'测试模型理由'},errorCode:null,usage:{...NOT_SENT_USAGE}};
  await f.execution.terminal(f.claim,f.submission!.id,outcome);await f.store.settle(f.claim,outcome);return f;
 }
 it('applies one plan atomically, preserves the original classroom, and starts the saved plan from the learner card',async()=>{
  const f=await setup('schedule_practice'),input={clientRequestId:randomUUID(),expectedSessionVersion:f.lesson.version};
  const first=await f.lessons.acceptAgentTurn(f.user,f.set,f.lesson.id,f.turn.id,input);
  expect(first.status).toBe('applied');expect(first.session.currentStep!.id).toBe('D01');expect(first.session.delivery).toBeNull();
  const repeat=await f.lessons.acceptAgentTurn(f.user,f.set,f.lesson.id,f.turn.id,input);expect(repeat).toMatchObject({replayed:true});
  expect(await f.db.query('SELECT id FROM study_knowledge_practices')).toHaveLength(1);
  const service=new KnowledgePracticeService(f.db),list=await service.list(f.user);
  expect(list.items[0]!.status).toBe('planned');
  const start=await service.start(f.user,{clientRequestId:randomUUID(),adultAvailability:'present'},list.items[0]!.id);
  expect(start.session.id).not.toBe(f.lesson.id);expect(start.session.stepCount).toBeLessThanOrEqual(3);
 });
 it('offers a try without help exposure and discards stale schedules before they can create a plan',async()=>{
  const f=await setup('offer_independent_try');
  const result=await f.lessons.acceptAgentTurn(f.user,f.set,f.lesson.id,f.turn.id,{clientRequestId:randomUUID(),expectedSessionVersion:1});
  expect(result.status).toBe('applied');expect(result.session.delivery).toBeNull();
  expect(await f.db.query("SELECT id FROM study_lesson_events WHERE kind IN ('help_issued','adult_help_reported')")).toHaveLength(0);
  const stale=await setup('schedule_practice');
  const courses=new CourseService(stale.db),course=(await courses.create(stale.user,stale.set,{clientRequestId:randomUUID(),templateId:'segment-counting-v1',expectedLearnerVersion:1})).course;
  await courses.confirm(stale.user,stale.set,course.id,{clientRequestId:randomUUID(),expectedVersion:1});
  const sibling=(await stale.lessons.start(stale.user,stale.set,course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  await act(stale,sibling,'submit',{answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:'none',pairs:[{from:'A',to:'B'}]}});
  const rejected=await stale.lessons.acceptAgentTurn(stale.user,stale.set,stale.lesson.id,stale.turn.id,{clientRequestId:randomUUID(),expectedSessionVersion:1});
  expect(rejected.status).toBe('stale');expect(await stale.db.query('SELECT id FROM study_knowledge_practices')).toHaveLength(0);
 },30000); // Includes two independently migrated teaching databases.
});
