import {randomUUID} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import type {Db,Queryable} from '../src/db/db.js';
import {CourseClassroomService,type ClassroomView} from '../src/services/course-classrooms.js';
import {MaterialKnowledgeService} from '../src/services/material-knowledge.js';
import {TrashService} from '../src/services/trash.js';
import {readCurriculumEvidence} from '../src/services/curriculum-evidence-source.js';
import {createStudySet,createTextMaterial} from '../src/services/study-data.js';
import {curriculumTaskDefinition,CURRICULUM_KNOWLEDGE_OBJECTIVES} from '../src/teaching/curriculum-knowledge.js';
import {evaluateKnowledgeHistory} from '../src/teaching/knowledge-state.js';
import {buildCoursePlan,type CoursePlan,type CourseId} from '../src/curriculum/index.js';
import {courseContentHash} from '../src/teaching/segment-course-template.js';
import {openTestDb} from './database.js';

describe('KS-004 trusted market and material classroom evidence',()=>{
 let db:Db,user:string,other:string,service:CourseClassroomService;
 beforeEach(async()=>{db=await openTestDb();const rows=await db.query<{id:string}>('INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id');user=rows[0]!.id;other=rows[1]!.id;service=new CourseClassroomService(db);},30000);
 afterEach(async()=>db.close());
 const begin=(courseId:CourseId='compare-quantities-v1',preference:'try_first'|'show_first'='try_first')=>service.start(user,{clientRequestId:randomUUID(),courseId,presentationPreference:preference}).then(r=>r.session);
 const act=(s:ClassroomView,action:string,extra:Record<string,unknown>={})=>service.act(user,s.id,{clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,action,...extra}).then(r=>r.session);
 async function correct(s:ClassroomView){
  const [row]=await db.query<{content_snapshot:CoursePlan}>('SELECT content_snapshot FROM study_classroom_sessions WHERE id=$1',[s.id]);
  const rule=row!.content_snapshot.steps.find(step=>step.id===s.currentStep!.id)!.rule!;
  return rule.kind==='choice'?{kind:'choice',choiceId:rule.correctChoiceId}:rule.kind==='number'?{kind:'number',value:rule.expected}:rule.kind==='allocation'?{kind:'allocation',left:2,right:rule.total-2}:{kind:'selection',objectIds:rule.correctObjectIds};
 }
 async function material(templateId:CourseId,body:string){
  const set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:'知识资料'})).studySet.id;
  const m=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'学习内容',body})).material,knowledge=new MaterialKnowledgeService(db),linked=await knowledge.read(user,set,m.id);
  return (await knowledge.start(user,set,m.id,{clientRequestId:randomUUID(),materialVersion:linked.materialVersion,sourceSha256:linked.sourceSha256,templateId,presentationPreference:'try_first'})).session;
 }
 function changed(change:(rows:Record<string,any>[],sql:string)=>void):Queryable{return{async query<T>(sql:string,params?:unknown[]){const rows=structuredClone(await db.query<Record<string,any>>(sql,params));change(rows,sql);return rows as T[];}};}

 it('maps every scored market task to a registered partial objective and never treats the finish as evidence',()=>{
  let count=0;for(const id of ['compare-quantities-v1','compose-five-v1','add-within-five-v1','solid-shapes-v1'] as const){const plan=buildCoursePlan(id,{presentationPreference:'try_first',density:'one_action'});for(const step of plan.steps){const target=curriculumTaskDefinition(plan,id,step.id);if(step.rule){expect(target).not.toBeNull();expect(CURRICULUM_KNOWLEDGE_OBJECTIVES.find(o=>o.knowledgeId===target!.knowledgeId)!.criteria.some(c=>c.id===target!.criterionId)).toBe(true);count++;}else expect(target).toBeNull();}}
  expect(count).toBe(13);expect(CURRICULUM_KNOWLEDGE_OBJECTIVES.every(o=>o.criteria.some(c=>c.required&&c.assessmentCoverage==='not_assessed'))).toBe(true);
 });
 it('regrades real immutable answers and requires explicit adult facts before counting independent success',async()=>{
  let session=await begin();session=await act(session,'submit',{answer:await correct(session)});
  const first=await readCurriculumEvidence(db,user,session.learnerId!);expect(first.excludedAttempts).toBe(0);expect(first.evidence[0]).toMatchObject({grade:{status:'correct'},adultHelp:'unknown',independent:false});
  session=await act(session,'next');session=await act(session,'skip');
  session=await act(session,'submit',{answer:await correct(session),adultHelp:'access_only'});
  const records=await db.query('SELECT * FROM study_classroom_attempts ORDER BY id'),read=await readCurriculumEvidence(db,user,session.learnerId!);
  expect(read.evidence[1]).toMatchObject({grade:{status:'correct'},helpLevel:'I',independent:true});
  const gradingChanged=await readCurriculumEvidence(changed((rows,sql)=>{if(sql.startsWith('SELECT a.*'))for(const r of rows)r.grade={status:'incorrect'};}),user,session.learnerId!);
  expect(gradingChanged.evidence.map(e=>(e.grade as any).status)).toEqual(['correct','correct']);
  expect(await db.query('SELECT * FROM study_classroom_attempts ORDER BY id')).toEqual(records);
  expect((await readCurriculumEvidence(db,other,session.learnerId!)).evidence).toEqual([]);
 });
 it('records helped corrections and pause-time help without rewriting an earlier independent answer',async()=>{
  let s=await begin('add-within-five-v1');s=await act(s,'submit',{answer:{kind:'number',value:0},adultHelp:'none'});
  s=await act(s,'pause',{draft:null,adultHelp:'math_hint'});s=await act(s,'resume');s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  const read=await readCurriculumEvidence(db,user,s.learnerId!);expect(read.excludedAttempts).toBe(0);
  expect(read.evidence).toMatchObject([{grade:{status:'incorrect'},helpLevel:'I',independent:true},{grade:{status:'correct'},helpLevel:'P',independent:false}]);
  expect(read.histories['math-1a-u01-05']![1]!.exclusionReasons).toContain('repeated_attempt');
 });
 it.each([['answer','E'],['math_hint','P'],[undefined,'unknown']] as const)('rebuilds submitted adult help %s through corrections and another source course as %s',async(adultHelp,level)=>{
  const body='5以内加法的初步认识。把两组物体合起来，求一共有多少。';
  let first=await material('add-within-five-v1',body);
  first=await act(first,'submit',{answer:await correct(first),...(adultHelp?{adultHelp}:{})});
  const firstAttempt=first.attempts[0]!.id;
  first=await act(first,'submit',{answer:await correct(first),adultHelp:'none'});
  let repeated=await material('add-within-five-v1',body);
  repeated=await act(repeated,'submit',{answer:await correct(repeated),adultHelp:'none'});
  // Model historical rows saved before the fix: reconstruction must use raw
  // owned events, even when stored attempt classifications have lost the help.
  const historical=changed((rows,sql)=>{
   if(sql.startsWith('SELECT a.*'))for(const r of rows)r.help_level='I';
   if(adultHelp===undefined&&sql.startsWith('SELECT e.*'))for(const r of rows)if(r.kind==='answer_submitted'&&r.data.attemptId===firstAttempt){delete r.data.adultHelp;delete r.data.evidenceVersion;}
  });
  const read=await readCurriculumEvidence(historical,user,first.learnerId!);
  expect(read.excludedAttempts).toBe(0);expect(read.evidence).toHaveLength(3);
  expect(new Set(read.evidence.map(e=>e.questionFingerprint)).size).toBe(1);
  expect(read.evidence.map(e=>e.helpLevel)).toEqual([level,level,level]);
  expect(read.evidence.every(e=>e.independent===false)).toBe(true);
  expect(read.evidence[1]).toMatchObject({adultHelp:'none',source:{attemptNumber:2}});
  expect(read.evidence[2]).toMatchObject({adultHelp:'none',priorQuestionSeen:true,source:{attemptNumber:1,sessionId:repeated.id}});
  expect(await readCurriculumEvidence(historical,user,first.learnerId!)).toEqual(read);
 });
 it('honors actual instruction and model delivery time, not their later mutable ACK status',async()=>{
  let s=await begin('add-within-five-v1');s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  s=(await service.issueExternalExplanation(user,s.id,{clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,text:'合并两组来数。',turnId:randomUUID()})).session;
  s=await act(s,'ack_help',{deliveryId:s.delivery!.id});s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  const read=await readCurriculumEvidence(db,user,s.learnerId!);expect(read.evidence).toMatchObject([{helpLevel:'I',independent:true},{helpLevel:'E',independent:false}]);
 });
 it('does not call a shape task independent after the same classroom demonstrated all four shapes',async()=>{
  let s=await begin('solid-shapes-v1','show_first');s=await act(s,'ack_help',{deliveryId:s.delivery!.id});s=await act(s,'next');s=await act(s,'skip');
  expect(s.currentStep!.id).toBe('solid-shapes-v1:practice');s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  expect(s.attempts[0]!.helpLevel).toBe('E');expect((await readCurriculumEvidence(db,user,s.learnerId!)).evidence[0]).toMatchObject({criterionId:'solids.cuboid',helpLevel:'E',independent:false});
 });
 it('invalid or missing source contexts do not become mistakes or independent evidence',async()=>{
  let s=await begin();s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  const missingEvent=await readCurriculumEvidence(changed((rows,sql)=>{if(sql.startsWith('SELECT e.*'))rows.splice(0,rows.length,...rows.filter(r=>r.kind!=='answer_submitted'));}),user,s.learnerId!);
  expect(missingEvent).toMatchObject({evidence:[],excludedAttempts:1});
  const forged=await readCurriculumEvidence(changed((rows,sql)=>{if(sql.startsWith('SELECT * FROM study_classroom_sessions'))for(const r of rows){r.content_snapshot.steps[0].rule.correctChoiceId='left';r.content_sha256=courseContentHash(r.content_snapshot);}}),user,s.learnerId!);
  expect(forged).toMatchObject({evidence:[],excludedAttempts:1});
  const old=await readCurriculumEvidence(changed((rows,sql)=>{if(sql.startsWith('SELECT e.*'))for(const r of rows)if(r.kind==='answer_submitted'){delete r.data.adultHelp;delete r.data.evidenceVersion;}}),user,s.learnerId!);
  expect(old.evidence[0]).toMatchObject({grade:{status:'correct'},helpLevel:'unknown',independent:false});
 });
 it('accumulates one knowledge history across market and uploaded-source courses while deduplicating repeated mathematics',async()=>{
  let market=await begin('add-within-five-v1');market=await act(market,'submit',{answer:await correct(market),adultHelp:'none'});
  let one=await material('add-within-five-v1','5以内加法的初步认识。把两组物体合起来，求一共有多少。');one=await act(one,'submit',{answer:await correct(one),adultHelp:'none'});
  let two=await material('add-within-five-v1','5以内加法的初步认识。把两组物体合起来，求一共有多少。');two=await act(two,'submit',{answer:await correct(two),adultHelp:'none'});
  const read=await readCurriculumEvidence(db,user,market.learnerId!);expect(read.excludedAttempts).toBe(0);expect(read.histories['math-1a-u01-05']).toHaveLength(3);
  expect(read.evidence.map(e=>(e.source as any).kind)).toEqual(['market_classroom_attempt','material_classroom_attempt','material_classroom_attempt']);
  expect(read.evidence[1]!.questionFingerprint).toBe(read.evidence[2]!.questionFingerprint);expect(read.evidence[2]).toMatchObject({priorQuestionSeen:true,independent:false});
  const state=evaluateKnowledgeHistory(CURRICULUM_KNOWLEDGE_OBJECTIVES.find(o=>o.knowledgeId==='math-1a-u01-05')!,read.histories['math-1a-u01-05']!);
  expect(state).toMatchObject({status:'needs_practice',observedAttempts:3});expect(state.reasonCodes).toContain('assessment_gap');
  expect(await db.query('SELECT * FROM study_curriculum_outbox')).toHaveLength(6);
 });
 it('excludes intrinsic strategy prompts and unlinked material plans, even with a matching answer key',async()=>{
  let s=await material('compare-quantities-v1','比较两组数量。比多少。');s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  expect(s.attempts[0]!.helpLevel).toBe('P');expect((await readCurriculumEvidence(db,user,s.learnerId!)).evidence[0]).toMatchObject({helpLevel:'P',independent:false});
  const absent=await readCurriculumEvidence(changed((rows,sql)=>{if(sql.includes('FROM study_material_classrooms m JOIN study_material_versions'))rows.splice(0);}),user,s.learnerId!);
  expect(absent).toMatchObject({evidence:[],excludedAttempts:1});
 });
 it('keeps an unanswered task unobserved and excludes a response that cannot be deterministically parsed',async()=>{
  let s=await begin('add-within-five-v1');s=await act(s,'submit',{answer:{},adultHelp:'none'});
  const read=await readCurriculumEvidence(db,user,s.learnerId!),objective=CURRICULUM_KNOWLEDGE_OBJECTIVES.find(o=>o.knowledgeId==='math-1a-u01-05')!;
  expect(read.evidence[0]).toMatchObject({grade:{status:'unanswered'},independent:false});
  expect(evaluateKnowledgeHistory(objective,read.histories[objective.knowledgeId]!)).toMatchObject({status:'unknown',observedAttempts:0});
  const invalid=await readCurriculumEvidence(changed((rows,sql)=>{if(sql.startsWith('SELECT a.*'))for(const r of rows)r.response={kind:'number',value:'model says correct'};}),user,s.learnerId!);
  expect(invalid).toMatchObject({evidence:[],excludedAttempts:1});
 });
 it('preserves source-bound historical evidence when its study set moves to the recycle bin',async()=>{
  let s=await material('add-within-five-v1','学习5以内加法，把两组数量合起来。');s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  const before=await readCurriculumEvidence(db,user,s.learnerId!),[binding]=await db.query<{study_set_id:string}>('SELECT study_set_id FROM study_material_classrooms WHERE session_id=$1',[s.id]);
  await new TrashService(db).change(user,binding!.study_set_id,{clientRequestId:randomUUID(),version:0,deleted:true});
  await expect(service.get(user,s.id)).rejects.toMatchObject({code:'not_found'});
  expect(await readCurriculumEvidence(db,user,s.learnerId!)).toEqual(before);
 });
 it('carries all-shape instruction exposure into another course that reuses the same mathematical picture',async()=>{
  let market=await begin('solid-shapes-v1','show_first');market=await act(market,'ack_help',{deliveryId:market.delivery!.id});
  let s=await material('solid-shapes-v1','认识立体图形：正方体、长方体、圆柱和球。');s=await act(s,'skip');s=await act(s,'skip');
  expect(s.currentStep!.id).toBe('solid-shapes-v1:practice');s=await act(s,'submit',{answer:await correct(s),adultHelp:'none'});
  const read=await readCurriculumEvidence(db,user,s.learnerId!);expect(read.excludedAttempts).toBe(0);
  expect(read.evidence[0]).toMatchObject({criterionId:'solids.cuboid',helpLevel:'E',independent:false});
 });
 it('same mathematics keeps its identity across decorative skins and rejects a fabricated correct key',()=>{
  const plan=buildCoursePlan('add-within-five-v1',{presentationPreference:'try_first',density:'one_action'}),step=plan.steps[0]!,first=curriculumTaskDefinition(plan,'add-within-five-v1',step.id)!;
  for(const group of step.visual!.groups)for(const object of group.objects){object.kind='pear';object.label='new';object.color='red';}
  expect(curriculumTaskDefinition(plan,'add-within-five-v1',step.id)!.questionFingerprint).toBe(first.questionFingerprint);
  (step.rule as {expected:number}).expected=5;expect(()=>curriculumTaskDefinition(plan,'add-within-five-v1',step.id)).toThrow(/invalid_addition_key/);
 });
});
