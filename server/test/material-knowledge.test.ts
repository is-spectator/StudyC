import {randomUUID} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import type {Db} from '../src/db/db.js';
import {createApp} from '../src/api/app.js';
import {MaterialKnowledgeService} from '../src/services/material-knowledge.js';
import {CourseClassroomService,type ClassroomView} from '../src/services/course-classrooms.js';
import {KnowledgeEvaluationService} from '../src/services/knowledge-evaluations.js';
import {readCurriculumEvidence} from '../src/services/curriculum-evidence-source.js';
import {createStudySet,createTextMaterial,updateTextMaterial} from '../src/services/study-data.js';
import {TrashService} from '../src/services/trash.js';
import {courseContentHash} from '../src/teaching/segment-course-template.js';
import type {CoursePlan} from '../src/curriculum/contracts.js';
import {openTestDb} from './database.js';

const body='5以内加法：两组放到一起。例子是2+1=3。',csrf='s'.repeat(43),origin='https://study.clyna.ai';
describe('KS-004 material associations, safe courses and shared learning evidence',()=>{
 let db:Db,user:string,other:string,set:string,material:string,service:MaterialKnowledgeService,classrooms:CourseClassroomService;
 beforeEach(async()=>{
  db=await openTestDb();const users=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id');user=users[0]!.id;other=users[1]!.id;
  set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'资料课程'})).studySet.id;
  material=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'数学资料',body})).material.id;
  service=new MaterialKnowledgeService(db);classrooms=new CourseClassroomService(db);
 },30000);
 afterEach(async()=>db.close());
 const input=(state:Awaited<ReturnType<MaterialKnowledgeService['read']>>)=>({clientRequestId:randomUUID(),materialVersion:state.materialVersion,sourceSha256:state.sourceSha256,templateId:'add-within-five-v1',presentationPreference:'try_first'});
 const act=async(s:ClassroomView,action:string,fields:Record<string,unknown>={})=>(await classrooms.act(user,s.id,{clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,action,...fields})).session;
 const answer=async(s:ClassroomView)=>{
  const [row]=await db.query<{content_snapshot:CoursePlan}>('SELECT content_snapshot FROM study_classroom_sessions WHERE user_id=$1 AND id=$2',[user,s.id]);
  const rule=row!.content_snapshot.steps.find(step=>step.id===s.currentStep!.id)!.rule!;if(rule.kind!=='number')throw Error('number expected');return{kind:'number',value:rule.expected};
 };
 const state=async()=>new KnowledgeEvaluationService(db).read(user);

 it('associates immutable body versions without creating a child, answer or mastery result',async()=>{
  const first=await service.read(user,set,material),again=await service.read(user,set,material);
  expect(again).toEqual(first);expect(first.links.map(l=>l.knowledgeId)).toEqual(['math-1a-u01-05']);expect(first.courses[0]!.available).toBe(true);
  for(const q of first.links[0]!.quotes)expect(body.slice(q.start,q.end)).toBe(q.text);
  expect(await db.query('SELECT * FROM study_material_knowledge')).toHaveLength(1);
  expect(await db.query('SELECT * FROM study_learner_identities')).toHaveLength(0);expect(await db.query('SELECT * FROM study_classroom_attempts')).toHaveLength(0);
  expect((await state()).entries.every(e=>e.status==='unknown')).toBe(true);
  await expect(db.query("UPDATE study_material_knowledge SET links='[]'")).rejects.toThrow(/immutable/);
  await updateTextMaterial(db,user,set,material,{version:1,body:'认识线段：这条线段分成10份，一共有多少条线段？'});
  const edited=await service.read(user,set,material);expect(edited.materialVersion).toBe(2);expect(edited.sourceSha256).not.toBe(first.sourceSha256);
  expect(edited.links.map(l=>l.knowledgeId)).toEqual(['math-2a-u01-04','studyc-count-segments']);expect(edited.courses).toEqual([]);expect(await db.query('SELECT * FROM study_material_knowledge')).toHaveLength(2);
 });
 it('starts one source-bound classroom under concurrent replays and rejects changed requests',async()=>{
  const association=await service.read(user,set,material),request=input(association);
  const starts=await Promise.all([service.start(user,set,material,request),service.start(user,set,material,request)]);
  expect(starts.map(r=>r.replayed).sort()).toEqual([false,true]);expect(starts[0]!.session.id).toBe(starts[1]!.session.id);
  const session=starts[0]!.session;expect(session.courseId).toMatch(/^material-/);expect(session.learnerId).toBeTruthy();expect(session.currentStep!.id).toBe('add-within-five-v1:try');
  expect(await db.query('SELECT id FROM study_material_classrooms')).toHaveLength(1);expect(await db.query('SELECT id FROM study_classroom_sessions')).toHaveLength(1);
  expect((await service.read(user,set,material)).sessions[0]!.sessionId).toBe(session.id);
  expect((await classrooms.get(user,session.id)).id).toBe(session.id);expect(JSON.stringify(session)).not.toMatch(/correctChoiceId|"expected"|bodySha256|correctObjectIds/);
  await expect(service.start(user,set,material,{...request,presentationPreference:'show_first'})).rejects.toMatchObject({code:'idempotency_conflict'});
  const [binding]=await db.query<{source_sha256:string;material_version:number}>('SELECT source_sha256,material_version FROM study_material_classrooms');expect(binding).toEqual({source_sha256:courseContentHash(body),material_version:1});
 });
 it('rejects stale starts but replays the original class after an owned source edit without rewriting its frozen content',async()=>{
  const first=await service.read(user,set,material),request=input(first),started=await service.start(user,set,material,request);
  const frozen=await db.query('SELECT content_snapshot,content_sha256 FROM study_classroom_sessions WHERE id=$1',[started.session.id]);
  await updateTextMaterial(db,user,set,material,{version:1,body:'5以内加法。3+2=5。'});
  await expect(service.start(user,set,material,{...request,clientRequestId:randomUUID()})).rejects.toMatchObject({code:'version_conflict'});
  expect((await service.start(user,set,material,request)).session.id).toBe(started.session.id);
  expect(await db.query('SELECT content_snapshot,content_sha256 FROM study_classroom_sessions WHERE id=$1',[started.session.id])).toEqual(frozen);
  expect((await classrooms.get(user,started.session.id)).id).toBe(started.session.id);
 });
 it('combines verified market and material answers on one knowledge identity, while repeat recipes add no independent successes',async()=>{
  const market=(await classrooms.start(user,{clientRequestId:randomUUID(),courseId:'add-within-five-v1',presentationPreference:'try_first'})).session;
  await act(market,'submit',{answer:await answer(market),adultHelp:'access_only'});
  const before=(await state()).entries.find(e=>e.knowledgeId==='math-1a-u01-05')!;expect(before).toMatchObject({status:'needs_practice',observedAttempts:1,independentSuccesses:1});
  const generated=(await service.start(user,set,material,input(await service.read(user,set,material)))).session;
  expect(generated.learnerId).toBe(market.learnerId);
  await act(generated,'submit',{answer:await answer(generated),adultHelp:'none'});
  const combined=(await state()).entries.find(e=>e.knowledgeId==='math-1a-u01-05')!;expect(combined).toMatchObject({status:'needs_practice',observedAttempts:2,independentSuccesses:2});
  expect(combined.criteria.some(c=>c.assessmentCoverage==='not_assessed')).toBe(true);
  const repeated=(await service.start(user,set,material,input(await service.read(user,set,material)))).session;
  await act(repeated,'submit',{answer:await answer(repeated),adultHelp:'none'});
  expect((await state()).entries.find(e=>e.knowledgeId==='math-1a-u01-05')).toMatchObject({observedAttempts:3,independentSuccesses:2});
  const raw=await readCurriculumEvidence(db,user,market.learnerId!);expect(raw.excludedAttempts).toBe(0);expect(new Set(raw.evidence.map(e=>(e.source as {kind:string}).kind))).toEqual(new Set(['market_classroom_attempt','material_classroom_attempt']));
  expect((await db.query('SELECT * FROM study_curriculum_outbox_receipts')).length).toBe((await db.query('SELECT * FROM study_curriculum_outbox')).length);
 });
 it('keeps absent answers and generated courses with unreliable mathematics out of mastery',async()=>{
  const started=(await service.start(user,set,material,input(await service.read(user,set,material)))).session;
  await act(started,'submit',{answer:{},adultHelp:'none'});
  expect((await state()).entries.every(e=>e.status==='unknown')).toBe(true);
  await updateTextMaterial(db,user,set,material,{version:1,body:'5以内加法：2+1=5'});
  const invalid=await service.read(user,set,material);expect(invalid.links[0]!.knowledgeId).toBe('math-1a-u01-05');expect(invalid.courses[0]!.available).toBe(false);
  await expect(service.start(user,set,material,input(invalid))).rejects.toMatchObject({code:'invalid_input'});expect(await db.query('SELECT * FROM study_material_classrooms')).toHaveLength(1);
 });
 it('accepts all four bounded material recipes through the same trusted reader, not only arithmetic',async()=>{
  const cases=[['compare-quantities-v1','比多少：用一一对应比较两组物体的个数。'],['compose-five-v1','5的分与合：把5颗分成两部分。'],['solid-shapes-v1','认识立体图形：正方体、长方体、球和圆柱。']] as const;
  for(const [templateId,content] of cases){
   const saved=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'结构题资料',body:content})).material;
   const association=await service.read(user,set,saved.id),opened=await service.start(user,set,saved.id,{...input(association),templateId});
   const s=opened.session,[row]=await db.query<{content_snapshot:CoursePlan}>('SELECT content_snapshot FROM study_classroom_sessions WHERE id=$1',[s.id]),rule=row!.content_snapshot.steps.find(step=>step.id===s.currentStep!.id)!.rule!;
   const response=rule.kind==='choice'?{kind:'choice',choiceId:rule.correctChoiceId}:rule.kind==='number'?{kind:'number',value:rule.expected}:rule.kind==='selection'?{kind:'selection',objectIds:rule.correctObjectIds}:{kind:'allocation',left:2,right:3};
   await act(s,'submit',{answer:response,adultHelp:'none'});
   const observed=await readCurriculumEvidence(db,user,s.learnerId!);expect(observed.excludedAttempts).toBe(0);expect(observed.evidence.length).toBeGreaterThan(0);
  }
  expect((await state()).entries.filter(e=>e.status==='needs_practice').map(e=>e.knowledgeId)).toEqual(['math-1a-u01-02','math-1a-u01-04','math-1a-u03-01']);
 });
 it('checks HTTP auth, bounded input, CSRF, ownership and source context without a public evidence writer',async()=>{
  const app=createApp(db,{releaseId:'material-knowledge-test',rateLimitSecret:new TextEncoder().encode('material-knowledge-synthetic-secret000'),sessionFetch:async(_url,init)=>Response.json({userId:new Headers(init?.headers).get('cookie')?.split('=')[1],csrfToken:csrf})});
  const root=`/v1/study/sets/${set}/materials/${material}/knowledge`,request=input(await service.read(user,set,material));
  const req=(path:string,method='GET',data?:unknown,who=user,token=csrf)=>app.request(path,{method,headers:{cookie:'__Host-planplan-session='+who,origin,'X-PlanPlan-Expected-User':who,'X-CSRF-Token':token,'content-type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});
  expect((await app.request(root)).status).toBe(401);expect((await req(root,'GET',undefined,other)).status).toBe(404);
  expect((await req(root+'?learnerId='+randomUUID())).status).toBe(400);expect((await req(root,'PATCH',{})).status).toBe(405);
  expect((await req(root+'/courses','POST',request,user,'')).status).toBe(403);
  expect((await req(root+'/courses','POST',{...request,knowledgeId:'math-1a-u01-05'})).status).toBe(400);
  expect((await req(root+'/courses','POST',{...request,question:'x'.repeat(3000)})).status).toBe(413);
  expect((await req(root+'/courses','POST',{...request,templateId:'solid-shapes-v1'})).status).toBe(400);
  expect((await req(root+'/courses','POST',request)).status).toBe(201);expect((await req(root+'/courses','POST',request)).status).toBe(200);
 });
 it('hides trashed source classrooms and cannot revive them by replaying a start key',async()=>{
  const request=input(await service.read(user,set,material)),started=await service.start(user,set,material,request);
  await new TrashService(db).change(user,set,{clientRequestId:randomUUID(),version:0,deleted:true});
  await expect(service.read(user,set,material)).rejects.toMatchObject({code:'not_found'});
  await expect(service.start(user,set,material,request)).rejects.toMatchObject({code:'not_found'});
  await expect(classrooms.get(user,started.session.id)).rejects.toMatchObject({code:'not_found'});
  expect((await classrooms.list(user)).items).toEqual([]);
 });
 it('rolls back the class, child identity and request if source binding fails before commit',async()=>{
  const request=input(await service.read(user,set,material));
  const failing:Db={query:db.query.bind(db),exec:db.exec.bind(db),close:db.close.bind(db),tx:(fn,key)=>db.tx(q=>fn({...q,query:async<T>(sql:string,params?:unknown[]):Promise<T[]>=>{if(sql.startsWith('INSERT INTO study_material_classrooms'))throw Error('synthetic source binding failure');return q.query<T>(sql,params);}}),key)};
  await expect(new MaterialKnowledgeService(failing).start(user,set,material,request)).rejects.toThrow('synthetic source binding failure');
  for(const table of ['study_classroom_sessions','study_classroom_events','study_classroom_commands','study_learner_identities','study_material_classrooms'])expect(await db.query('SELECT * FROM '+table)).toHaveLength(0);
 });
});
