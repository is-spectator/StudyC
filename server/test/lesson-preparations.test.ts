import {randomUUID} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import type {Db} from '../src/db/db.js';
import {checkMigrations,migrate} from '../src/db/migrations.js';
import {LessonPreparationService,type PreparationSettings,type PreparationView} from '../src/services/lesson-preparations.js';
import {LearnerService,EMPTY_LEARNER_FIELDS} from '../src/services/learner.js';
import {CourseService} from '../src/services/courses.js';
import {LessonSessionService} from '../src/services/lesson-sessions.js';
import {createStudySet} from '../src/services/study-data.js';
import {EMPTY_LESSON_DRAFT,type LessonDraft,type LessonSessionView} from '../src/teaching/lesson-session-contracts.js';
import {enumerateSegments,segmentGraph} from '../src/teaching/segment-counting.js';
import {dropAdditionsAfter,openTestDb} from './database.js';

const settings:PreparationSettings={adultAvailability:'present',sessionMinutes:15,diagnosticMode:'take',presentationPreference:'try_first',expressionPreference:'point'};
const answer=(fields:Partial<LessonDraft>={}):LessonDraft=>({...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:'none',...fields});
describe('evidence-bound preparations, private diagnostics and adaptive formal lessons',()=>{
 let db:Db,user:string,other:string,set:string,otherSet:string,preparations:LessonPreparationService,courses:CourseService,lessons:LessonSessionService;
 beforeEach(async()=>{db=await openTestDb();const users=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id');user=users[0]!.id;other=users[1]!.id;set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'备课'})).studySet.id;otherSet=(await createStudySet(db,other,{clientRequestId:randomUUID(),title:'他人'})).studySet.id;await new LearnerService(db).edit(user,{expectedVersion:0,fields:{...EMPTY_LEARNER_FIELDS,readingSupport:'self_read',ageMonths:95}});preparations=new LessonPreparationService(db);courses=new CourseService(db);lessons=new LessonSessionService(db)},30000);
 afterEach(async()=>db.close());
 const create=(overrides:Partial<PreparationSettings>={})=>preparations.create(user,set,{clientRequestId:randomUUID(),expectedLearnerVersion:1,settings:{...settings,...overrides}});
 const act=async(s:LessonSessionView,action:string,fields:Record<string,unknown>={})=>(await lessons.act(user,set,s.id,{clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,action,...fields})).session;
 const diagnosis=async(first=answer({pairs:[{from:'A',to:'B'},{from:'B',to:'C'}],total:2}),clarify?:'yes'|'no'|'unsure',second?:LessonDraft)=>{
  const created=await create(),started=await preparations.startDiagnostic(user,set,created.preparation.id,{clientRequestId:randomUUID(),expectedVersion:1});let session=started.session;
  session=await act(session,'submit',{answer:first});
  if(clarify)session=await act(session,'clarify_concept',{answer:clarify,adultHelp:'none'});
  session=await act(session,'next');
  const d03=second??answer({pairs:enumerateSegments(session.currentStep!.graph!),total:6});
  session=await act(session,'submit',{answer:d03});session=await act(session,'next');
  return{preparation:started.preparation,session};
 };
 const build=async(preparation:PreparationView)=>preparations.build(user,set,preparation.id,{clientRequestId:randomUUID(),expectedVersion:preparation.version});
 const confirm=async(courseId:string)=>courses.confirm(user,set,courseId,{clientRequestId:randomUUID(),expectedVersion:1});

 it('freezes settings and the real learner card, creates once under concurrent keys, and rejects forged abilities/ownership',async()=>{
  const raw={clientRequestId:randomUUID(),expectedLearnerVersion:1,settings};const pair=await Promise.all([preparations.create(user,set,raw),preparations.create(user,set,raw)]);
  expect(pair.map(r=>r.replayed).sort()).toEqual([false,true]);expect(pair[0]!.preparation.id).toBe(pair[1]!.preparation.id);
  const prep=pair[0]!.preparation;
  await expect(preparations.create(user,set,{...raw,settings:{...settings,sessionMinutes:5}})).rejects.toMatchObject({code:'idempotency_conflict'});
  await expect(preparations.create(user,set,{...raw,clientRequestId:randomUUID(),skills:{C1:'mastered'}})).rejects.toThrow();
  await expect(preparations.get(other,otherSet,prep.id)).rejects.toMatchObject({code:'not_found'});
  await expect(db.query("UPDATE study_lesson_preparations SET settings='{}' WHERE id=$1",[prep.id])).rejects.toThrow(/immutable/);
  expect((await new LearnerService(db).get(user)).skills.every(s=>s.status==='unobserved')).toBe(true);
 });
 it('keeps diagnostic courses draft and private, reuses one diagnostic session and creates a true receipt for a new key',async()=>{
  const {preparation}=await create();const key=randomUUID(),first=await preparations.startDiagnostic(user,set,preparation.id,{clientRequestId:key,expectedVersion:1});
  expect(first.session).toMatchObject({purpose:'diagnostic',preparationId:preparation.id,stepCount:2,currentStep:{id:'D01'}});
  expect(first.session).not.toHaveProperty('conceptClarification');expect(first.session.capabilities.canClarifyConcept).toBe(false);
  const nextKey=randomUUID(),again=await preparations.startDiagnostic(user,set,preparation.id,{clientRequestId:nextKey,expectedVersion:first.preparation.version});
  expect(again.session.id).toBe(first.session.id);expect(again.receipt.clientRequestId).toBe(nextKey);expect((await lessons.operation(user,set,first.session.id,nextKey)).receipt).toEqual(again.receipt);
  expect((await db.query('SELECT * FROM study_lesson_sessions')).length).toBe(1);expect((await courses.list(user,set)).items).toEqual([]);
  const id=first.preparation.diagnostic!.courseId;
  for(const operation of [()=>courses.get(user,set,id),()=>courses.confirm(user,set,id,{clientRequestId:randomUUID(),expectedVersion:1}),()=>courses.step(user,set,id,1,'D01'),()=>lessons.start(user,set,id,{clientRequestId:randomUUID(),expectedCourseVersion:1})])await expect(operation()).rejects.toMatchObject({code:'not_found'});
  await expect(db.query("UPDATE study_courses SET status='confirmed',confirmed_at=now() WHERE id=$1",[id])).rejects.toThrow(/Diagnostic course/);
 });
 it.each(['yes','no','unsure'] as const)('records one neutral %s clarification after first omission without replacing the first answer or draft',async(clarification)=>{
  const {preparation}=await create(),started=await preparations.startDiagnostic(user,set,preparation.id,{clientRequestId:randomUUID(),expectedVersion:1});let s=await act(started.session,'submit',{answer:answer({pairs:[{from:'A',to:'B'},{from:'B',to:'C'}],total:2})});
  expect(s.capabilities.canClarifyConcept).toBe(true);const original=structuredClone(s.attempts[0]),draft=s.draft;
  const body={clientRequestId:randomUUID(),expectedVersion:s.version,stepId:'D01',action:'clarify_concept',answer:clarification,adultHelp:'none'};
  const pair=await Promise.all([lessons.act(user,set,s.id,body),lessons.act(user,set,s.id,body)]);expect(pair.map(r=>r.replayed).sort()).toEqual([false,true]);s=pair[0]!.session;
  expect(s.attempts[0]).toEqual(original);expect(s.draft).toEqual(draft);expect(s.conceptClarification?.answer).toBe(clarification);expect(s.capabilities.canClarifyConcept).toBe(false);
  await expect(act(s,'clarify_concept',{answer:'no',adultHelp:'none'})).rejects.toMatchObject({code:'job_conflict'});
  s=await act(s,'next');s=await act(s,'skip',{draft:null});const built=await build(started.preparation);
  expect(built.preparation.adaptation!.route).toBe(clarification==='no'?'concept':'enumeration');
 });
 it('uses actual first diagnostic evidence to select different concept, duplicate and addition lessons without erasing enumeration',async()=>{
  const concept=await diagnosis(undefined,'no'),a=await build(concept.preparation);expect(a.preparation.adaptation!.route).toBe('concept');expect(a.preparation.adaptation!.selectedSteps).toEqual(['D02','G01','D01']);expect(a.preparation.adaptation!.assessment.status).toBe('deferred');
  const priorUser=user,priorSet=set;
  user=(await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT) RETURNING id'))[0]!.id;set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'重复'})).studySet.id;await new LearnerService(db).edit(user,{expectedVersion:0,fields:{...EMPTY_LEARNER_FIELDS,readingSupport:'self_read'}});
  const duplicate=await diagnosis(answer({pairs:[{from:'A',to:'B'},{from:'B',to:'A'}],total:2}),undefined,answer({pairs:[{from:'K',to:'L'},{from:'L',to:'K'}],total:2}));
  const b=await build(duplicate.preparation);expect(b.preparation.adaptation!.route).toBe('duplicate');expect(b.preparation.adaptation!.selectedSteps.slice(0,2)).toEqual(['D04','G03']);
  const freshUser=(await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT) RETURNING id'))[0]!.id;user=freshUser;set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'加法'})).studySet.id;await new LearnerService(db).edit(user,{expectedVersion:0,fields:{...EMPTY_LEARNER_FIELDS,readingSupport:'self_read'}});
  const addition=await diagnosis(answer({pairs:[{from:'A',to:'B'},{from:'A',to:'C'},{from:'B',to:'C'}],total:3}),undefined,answer({pairs:enumerateSegments(segmentGraph(['K','L','M','N'])),total:5}));
  const c=await build(addition.preparation);expect(c.preparation.adaptation!.route).toBe('addition');expect(c.preparation.adaptation!.selectedSteps[0]).toBe('G05');expect(c.preparation.adaptation!.preservedEvidence).toHaveLength(2);user=priorUser;set=priorSet;
 });
 it('does not infer concept from a total-only response or an adult-assisted first answer',async()=>{
  const result=await diagnosis(answer({total:2,adultHelp:'math_hint'}));const built=await build(result.preparation);expect(built.preparation.adaptation!.route).not.toBe('concept');
  const [original]=await db.query<{response:LessonDraft}>('SELECT response FROM study_lesson_attempts WHERE session_id=$1 AND question_id=\'D01\' AND number=1',[result.session.id]);expect(original!.response.adultHelp).toBe('math_hint');
 });
 it('records a clarification after issued mathematical help but never uses it as independent concept evidence',async()=>{
  const {preparation}=await create(),started=await preparations.startDiagnostic(user,set,preparation.id,{clientRequestId:randomUUID(),expectedVersion:1});let s=await act(started.session,'submit',{answer:answer({pairs:[{from:'A',to:'B'},{from:'B',to:'C'}],total:2})});
  s=await act(s,'request_help');s=await act(s,'clarify_concept',{answer:'no',adultHelp:'none'});
  expect(s.attempts[0]!.helpSnapshot.independence).toBe('I');const [event]=await db.query<{data:{eligibleIndependent:boolean;answer:string}}>('\u0053ELECT data FROM study_lesson_events WHERE session_id=$1 AND kind=\'concept_clarification\'',[s.id]);expect(event!.data).toMatchObject({answer:'no',eligibleIndependent:false});
  s=await act(s,'skip',{draft:null});s=await act(s,'skip',{draft:null});expect((await build(started.preparation)).preparation.adaptation!.route).toBe('enumeration');
 });
 it('skip diagnostic remains unobserved; formal course requires confirmation and child choice freezes before any first task display',async()=>{
  const {preparation}=await create({diagnosticMode:'skip',presentationPreference:'show_first'}),built=await build(preparation);expect(built.preparation.adaptation!.baseline.status).toBe('skipped');expect(built.course.status).toBe('draft');expect(built.course.preview.adaptivePlan!.selectedSteps[0]).toBe('G02');
  await expect(lessons.start(user,set,built.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).rejects.toMatchObject({code:'job_conflict'});await confirm(built.course.id);
  const request={clientRequestId:randomUUID(),expectedCourseVersion:1,childChoice:{presentationPreference:'try_first',expressionPreference:'written'},adultAvailability:'present'};
  const started=await lessons.start(user,set,built.course.id,request);expect(started.session.currentStep!.id).toBe('G03');expect(started.session.delivery).toBeNull();expect(started.session.currentStep!.presentation?.expressionPreference).toBe('written');
  const raw=JSON.stringify(started.session);expect(raw).not.toMatch(/selectedSteps|evidenceRefs|skippedSteps|independentFirstAttemptIds|assessment.*exposure/);
  await expect(lessons.start(user,set,built.course.id,{...request,clientRequestId:randomUUID(),childChoice:{presentationPreference:'show_first'}})).rejects.toMatchObject({code:'job_conflict'});
  expect((await lessons.start(user,set,built.course.id,request)).session.currentStep!.id).toBe('G03');
  expect(await courses.step(user,set,built.course.id,1,'G03')).toMatchObject({id:'G03',presentation:{expressionPreference:'written'}});await expect(courses.step(user,set,built.course.id,1,'I01')).rejects.toMatchObject({code:'not_found'});
 });
 it('allows preparing without a reader but blocks starting or resuming until a current adult can read for the whole lesson',async()=>{
  await new LearnerService(db).edit(user,{expectedVersion:1,fields:{...EMPTY_LEARNER_FIELDS,readingSupport:'adult_read'}});
  const created=await preparations.create(user,set,{clientRequestId:randomUUID(),expectedLearnerVersion:2,settings:{...settings,diagnosticMode:'skip',adultAvailability:'none'}}),built=await build(created.preparation);await confirm(built.course.id);
  expect(built.course.preview.adaptivePlan!.startGate.canStart).toBe(false);
  await expect(lessons.start(user,set,built.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1,adultAvailability:'none'})).rejects.toMatchObject({code:'job_conflict'});
  const started=await lessons.start(user,set,built.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1,adultAvailability:'present'});let s=await act(started.session,'pause',{draft:answer({text:'等家长回来'})});
  await expect(act(s,'resume')).rejects.toMatchObject({code:'job_conflict'});await expect(act(s,'resume',{adultAvailability:'start_only'})).rejects.toMatchObject({code:'job_conflict'});
  s=await act(s,'resume',{adultAvailability:'present'});expect(s.draft!.text).toBe('等家长回来');expect(s.status).toBe('active');
 });
 it('rechecks cross-course exposure at start and again before a future assessment is presented',async()=>{
  const first=await create({diagnosticMode:'skip'}),built=await build(first.preparation);await confirm(built.course.id);let adapted=(await lessons.start(user,set,built.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  expect(built.course.preview.adaptivePlan!.assessment.questionId).toBe('I01');
  const standard=(await courses.create(user,set,{clientRequestId:randomUUID(),templateId:'segment-counting-v1',expectedLearnerVersion:1})).course;await confirm(standard.id);let another=(await lessons.start(user,set,standard.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  while(another.currentStep!.id!=='I01')another=await act(another,'skip',{draft:null});
  while(adapted.currentStep!.id!=='I01')adapted=await act(adapted,'skip',{draft:null});
  expect(adapted.currentStep!.kind).toBe('practice');expect(adapted.adaptation!.assessmentStatus).toBe('no_fresh_question');
  const later=await create({diagnosticMode:'skip'}),laterBuilt=await build(later.preparation);expect(laterBuilt.preparation.adaptation!.assessment.questionId).toBe('I02');
  expect((await new LearnerService(db).get(user)).skills.every(s=>s.status==='unobserved')).toBe(true);expect(await db.query('SELECT * FROM study_memory_outbox')).toHaveLength(0);
 });
 it('rejects changed cards and atomically rolls back a failed adaptive plan insert before replaying the same build key',async()=>{
  const created=await create({diagnosticMode:'skip'});await new LearnerService(db).edit(user,{expectedVersion:1,fields:{...EMPTY_LEARNER_FIELDS,nickname:'新卡'}});await expect(build(created.preparation)).rejects.toMatchObject({code:'version_conflict'});
  const current=await preparations.create(user,set,{clientRequestId:randomUUID(),expectedLearnerVersion:2,settings:{...settings,diagnosticMode:'skip'}}),body={clientRequestId:randomUUID(),expectedVersion:1};
  await db.exec("CREATE FUNCTION reject_adaptive_plan() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'synthetic plan rejection'; END; $$ LANGUAGE plpgsql; CREATE TRIGGER reject_adaptive_plan BEFORE INSERT ON study_adaptive_course_plans FOR EACH ROW EXECUTE FUNCTION reject_adaptive_plan();");
  await expect(preparations.build(user,set,current.preparation.id,body)).rejects.toThrow('synthetic plan rejection');expect((await preparations.get(user,set,current.preparation.id)).status).toBe('prepared');expect((await courses.list(user,set)).items).toEqual([]);
  await db.exec('DROP TRIGGER reject_adaptive_plan ON study_adaptive_course_plans; DROP FUNCTION reject_adaptive_plan();');
  const success=await preparations.build(user,set,current.preparation.id,body);expect(success.replayed).toBe(false);expect((await preparations.build(user,set,current.preparation.id,body)).replayed).toBe(true);
  await expect(db.query("UPDATE study_adaptive_course_plans SET mainline='[\"G04\"]' WHERE course_id=$1",[success.course.id])).rejects.toThrow(/immutable/);
 });
 it('upgrades v35 without rewriting old history and detects preparation schema drift',async()=>{
  await dropAdditionsAfter(db,35);const before=await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');await migrate(db);await migrate(db);await checkMigrations(db);expect(await db.query('SELECT * FROM studyc_schema_migrations WHERE version<=35 ORDER BY version')).toEqual(before);
  await db.exec('ALTER TABLE study_lesson_preparations ADD COLUMN bypass text');await expect(checkMigrations(db)).rejects.toThrow(/drift/);
 },30000);
});
