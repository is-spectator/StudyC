import type { ParentCourseView } from '../teaching/course-contracts.js';
import type { LessonSessionView, LessonReceipt } from '../teaching/lesson-session-contracts.js';
import {deriveAdaptivePlan,type AdaptivePlan,type AdaptiveChildChoice,type AdaptivePlanInput} from '../teaching/adaptive-segment-course.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Db,Queryable,Transaction} from '../db/db.js';
import {GenerationError} from '../generation/types.js';
import {requireVisibleSet} from './set-visibility.js';
import {courseContentHash,reviewedSegmentCourse,validateReviewedCourse} from '../teaching/segment-course-template.js';
import {CourseService} from './courses.js';
import {LessonSessionService} from './lesson-sessions.js';
import {learnerFields,type LearnerFields} from './learner.js';
import type {LessonAttempt} from '../teaching/lesson-session-contracts.js';

export interface PreparationSettings {
  adultAvailability:'present'|'start_only'|'none';
  sessionMinutes:number;
  diagnosticMode:'take'|'skip';
  presentationPreference:'try_first'|'show_first'|'unspecified';
  expressionPreference:'point'|'written'|'unspecified';
}
export interface PreparationView {
  id:string;version:number;learnerId:string;learnerCardVersion:number;
  sourceKind:'reviewed_template';templateId:'segment-counting-v1';
  settings:PreparationSettings;status:'prepared'|'diagnosing'|'built';
  diagnostic:{courseId:string;sessionId:string}|null;
  courseId:string|null;adaptation:AdaptivePlan|null;createdAt:string;updatedAt:string;
}
export type PreparationCreateResult={preparation:PreparationView;replayed:boolean};
export type PreparationDiagnosticResult=PreparationCreateResult&{session:LessonSessionView;receipt:LessonReceipt};
export type PreparationBuildResult=PreparationCreateResult&{course:ParentCourseView};

const uuid=z.uuid().transform(v=>v.toLowerCase()),version=z.number().int().positive().max(2147483646);
const settingsSchema=z.object({adultAvailability:z.enum(['present','start_only','none']),sessionMinutes:z.number().int().min(5).max(60),diagnosticMode:z.enum(['take','skip']),presentationPreference:z.enum(['try_first','show_first','unspecified']),expressionPreference:z.enum(['point','written','unspecified'])}).strict();
const createSchema=z.object({clientRequestId:uuid,expectedLearnerVersion:version,settings:settingsSchema}).strict();
const commandSchema=z.object({clientRequestId:uuid,expectedVersion:version}).strict();
export interface PreparationRow {
 id:string;user_id:string;study_set_id:string;learner_id:string;learner_card_version:number;version:number;status:PreparationView['status'];settings:PreparationSettings;
 learner_snapshot:{version:number;fields:LearnerFields;source:'parent';confirmed:true};learner_snapshot_sha256:string;
 diagnostic_course_id:string|null;diagnostic_session_id:string|null;formal_course_id:string|null;adaptive_plan:AdaptivePlan|null;adaptive_plan_sha256:string|null;created_at:Date|string;updated_at:Date|string;
}
const missing=()=>new GenerationError('not_found','没有找到这次备课。');
const conflict=()=>new GenerationError('version_conflict','备课或孩子学习卡已经变化，请重新核对；学习卡改变后请新建备课。');
const blocked=(message:string)=>new GenerationError('job_conflict',message);
const iso=(value:Date|string)=>new Date(value).toISOString();
const present=(r:PreparationRow):PreparationView=>({id:r.id,version:r.version,learnerId:r.learner_id,learnerCardVersion:r.learner_card_version,sourceKind:'reviewed_template',templateId:'segment-counting-v1',settings:r.settings,status:r.status,diagnostic:r.diagnostic_course_id&&r.diagnostic_session_id?{courseId:r.diagnostic_course_id,sessionId:r.diagnostic_session_id}:null,courseId:r.formal_course_id,adaptation:r.adaptive_plan,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at)});

/** Only DB-owned first attempts/clarifications/exposure may enter the pure rules. */
export async function derivePreparationInTransaction(q:Queryable,user:string,set:string,id:string,childChoice?:AdaptiveChildChoice,adultAvailability?:PreparationSettings['adultAvailability']) {
 await requireVisibleSet(q,user,set);
 const [row]=await q.query<PreparationRow>('SELECT * FROM study_lesson_preparations WHERE id=$1 AND user_id=$2 AND study_set_id=$3',[id,user,set]);
 if(!row)throw missing();
 if(courseContentHash(row.learner_snapshot)!==row.learner_snapshot_sha256)throw blocked('备课中的学习卡快照需要核对。');
 const [current]=await q.query<{version:number}>('SELECT version FROM study_learners WHERE id=$1 AND user_id=$2 FOR SHARE',[row.learner_id,user]);
 if(current?.version!==row.learner_card_version)throw conflict();
 let firstAttempts:LessonAttempt[]=[],clarifications:AdaptivePlanInput['diagnostic']['clarifications']=[];
 if(row.diagnostic_session_id){
  const attempts=await q.query<{id:string;question_id:string;number:number;response:LessonAttempt['response'];help_snapshot:LessonAttempt['helpSnapshot'];checks:LessonAttempt['checks'];submitted_at:Date|string}>(`SELECT a.* FROM study_lesson_attempts a JOIN study_lesson_sessions s ON s.id=a.session_id WHERE a.session_id=$1 AND a.user_id=$2 AND a.study_set_id=$3 AND a.number=1 AND a.question_id IN('D01','D03') AND s.purpose='diagnostic' AND s.preparation_id=$4 ORDER BY a.step_index`,[row.diagnostic_session_id,user,set,row.id]);
  firstAttempts=attempts.map(a=>({id:a.id,questionId:a.question_id,number:a.number,first:true,response:a.response,helpSnapshot:a.help_snapshot,checks:a.checks,submittedAt:iso(a.submitted_at)}));
  const events=await q.query<{id:string;data:{attemptId:string;answer:'yes'|'no'|'unsure';adultHelp:LessonAttempt['response']['adultHelp'];eligibleIndependent?:boolean}}>("SELECT id,data FROM study_lesson_events WHERE session_id=$1 AND user_id=$2 AND kind='concept_clarification' AND question_id='D01' ORDER BY sequence",[row.diagnostic_session_id,user]);
  clarifications=events.filter(e=>e.data.eligibleIndependent===true).map(e=>({eventId:e.id,attemptId:e.data.attemptId,questionId:'D01',answer:e.data.answer,adultHelp:e.data.adultHelp}));
 }
 const template=reviewedSegmentCourse(),exposure:NonNullable<AdaptivePlanInput['assessmentExposure']>={I01:'unknown',I02:'unknown'};
 for(const question of ['I01','I02'] as const){
  const graph=template.questions.find(q=>q.student.id===question)!.student.graph!;
  const fingerprint=courseContentHash({orientation:graph.orientation,offsets:graph.positions.map(p=>p.offset)});
  const [used]=await q.query<{seen:boolean}>(`SELECT EXISTS(SELECT 1 FROM study_lesson_events WHERE user_id=$1 AND learner_id=$2 AND graph_fingerprint=$3) OR EXISTS(SELECT 1 FROM study_lesson_attempts a JOIN study_lesson_sessions s ON s.id=a.session_id WHERE a.user_id=$1 AND s.learner_id=$2 AND a.graph_fingerprint=$3) AS seen`,[user,row.learner_id,fingerprint]);
  exposure[question]=used?.seen?'seen':'unseen';
 }
 const input:AdaptivePlanInput={learner:{version:row.learner_card_version,fields:learnerFields.parse(row.learner_snapshot.fields)},settings:{...settingsSchema.parse(row.settings),...(adultAvailability?{adultAvailability}:{})},diagnostic:{sessionId:row.diagnostic_session_id,firstAttempts,clarifications},assessmentExposure:exposure,...(childChoice?{childChoice}:{})};
 const build=deriveAdaptivePlan(input);validateReviewedCourse(build.template);
 return{row,input,build};
}

export class LessonPreparationService {
 constructor(private readonly db:Db){}
 // Diagnostics and plan derivation share lesson state; use the same outer lock
 // as answer writes without opening a nested transaction.
 private lock(user:string){return`studyc:lessons:${user}`}
 private async row(q:Queryable,user:string,set:string,id:string,write=false):Promise<PreparationRow>{
  const [r]=await q.query<PreparationRow>(`SELECT * FROM study_lesson_preparations WHERE id=$1 AND user_id=$2 AND study_set_id=$3${write?' FOR UPDATE':''}`,[id,user,set]);if(!r)throw missing();return r;
 }
 private async receipt(q:Queryable,user:string,key:string,action:string,hash:string){
  const [old]=await q.query<{preparation_id:string;request_digest:string;action:string}>('SELECT * FROM study_preparation_commands WHERE user_id=$1 AND client_request_id=$2',[user,key]);
  if(old&&(old.request_digest!==hash||old.action!==action))throw new GenerationError('idempotency_conflict','同一次备课请求的内容已变化，请核对原请求。');return old??null;
 }
 private async command(q:Queryable,r:PreparationRow,key:string,action:string,hash:string){await q.query('INSERT INTO study_preparation_commands(user_id,client_request_id,study_set_id,preparation_id,action,request_digest) VALUES($1,$2,$3,$4,$5,$6)',[r.user_id,key,r.study_set_id,r.id,action,hash])}
 async list(user:string,set:string):Promise<{items:PreparationView[]}>{set=uuid.parse(set);return this.db.tx(async q=>{await requireVisibleSet(q,user,set);return{items:(await q.query<PreparationRow>('SELECT * FROM study_lesson_preparations WHERE user_id=$1 AND study_set_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100',[user,set])).map(present)}})}
 async get(user:string,set:string,id:string):Promise<PreparationView>{set=uuid.parse(set);id=uuid.parse(id);return this.db.tx(async q=>{await requireVisibleSet(q,user,set);return present(await this.row(q,user,set,id))})}
 async create(user:string,set:string,raw:unknown):Promise<PreparationCreateResult>{
  set=uuid.parse(set);const input=createSchema.parse(raw),hash=courseContentHash({set,expectedLearnerVersion:input.expectedLearnerVersion,settings:input.settings});
  return this.db.tx(async q=>{
   await requireVisibleSet(q,user,set);const old=await this.receipt(q,user,input.clientRequestId,'create',hash);if(old)return{preparation:present(await this.row(q,user,set,old.preparation_id)),replayed:true};
   const [learner]=await q.query<{id:string;version:number;fields:LearnerFields;source:'parent';confirmed:true}>('SELECT id,version,fields,source,confirmed FROM study_learners WHERE user_id=$1 FOR SHARE',[user]);
   if(!learner)throw blocked('请先保存孩子学习卡，再准备课程。');if(learner.version!==input.expectedLearnerVersion)throw conflict();
   const [count]=await q.query<{n:string}>('SELECT count(*) AS n FROM study_lesson_preparations WHERE user_id=$1 AND study_set_id=$2',[user,set]);if(Number(count!.n)>=100)throw new GenerationError('quota_exceeded','这个学习集已保存100次备课，请使用现有备课。');
   const snapshot={version:learner.version,fields:learnerFields.parse(learner.fields),source:learner.source,confirmed:learner.confirmed};
   const [r]=await q.query<PreparationRow>('INSERT INTO study_lesson_preparations(id,user_id,study_set_id,learner_id,learner_card_version,settings,learner_snapshot,learner_snapshot_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[randomUUID(),user,set,learner.id,learner.version,JSON.stringify(input.settings),JSON.stringify(snapshot),courseContentHash(snapshot)]);
   await this.command(q,r!,input.clientRequestId,'create',hash);return{preparation:present(r!),replayed:false};
  },this.lock(user));
 }
 async startDiagnostic(user:string,set:string,id:string,raw:unknown):Promise<PreparationDiagnosticResult>{
  set=uuid.parse(set);id=uuid.parse(id);const input=commandSchema.parse(raw),hash=courseContentHash({set,id,expectedVersion:input.expectedVersion,action:'diagnostic'});
  return this.db.tx(async q=>{
   await requireVisibleSet(q,user,set);const r=await this.row(q,user,set,id,true),old=await this.receipt(q,user,input.clientRequestId,'diagnostic',hash),lessons=new LessonSessionService(this.db);
   if(old){if(old.preparation_id!==id||!r.diagnostic_session_id)throw missing();const operation=await lessons.operationInTransaction(q,user,set,r.diagnostic_session_id,input.clientRequestId);return{preparation:present(r),...operation,replayed:true};}
   if(r.version!==input.expectedVersion)throw conflict();if(r.status==='built'||r.settings.diagnosticMode!=='take')throw blocked('这份备课不再需要开始短诊断。');
   await derivePreparationInTransaction(q,user,set,id);
   if(r.diagnostic_session_id){const started=await lessons.startInTransaction(q,user,set,r.diagnostic_course_id!,{clientRequestId:input.clientRequestId,expectedCourseVersion:1,adultAvailability:r.settings.adultAvailability},{diagnosticPreparationId:id});await this.command(q,r,input.clientRequestId,'diagnostic',hash);return{preparation:present(r),session:started.session,receipt:started.receipt,replayed:true};}
   const template=reviewedSegmentCourse(),courseId=randomUUID();
   await q.query("INSERT INTO study_courses(id,user_id,study_set_id,learner_id,learner_card_version,version,title,template_id,source_kind,purpose,preparation_id) VALUES($1,$2,$3,$4,$5,1,'线段计数：两题短诊断','segment-counting-v1','reviewed_template','diagnostic',$6)",[courseId,user,set,r.learner_id,r.learner_card_version,id]);
   await q.query('INSERT INTO study_course_versions(course_id,user_id,study_set_id,version,content_snapshot,content_sha256) VALUES($1,$2,$3,1,$4,$5)',[courseId,user,set,JSON.stringify(template),courseContentHash(template)]);
   const started=await lessons.startInTransaction(q,user,set,courseId,{clientRequestId:input.clientRequestId,expectedCourseVersion:1,adultAvailability:r.settings.adultAvailability},{diagnosticPreparationId:id});
   const [updated]=await q.query<PreparationRow>("UPDATE study_lesson_preparations SET version=version+1,status='diagnosing',diagnostic_course_id=$2,diagnostic_session_id=$3,updated_at=now() WHERE id=$1 AND version=$4 RETURNING *",[id,courseId,started.session.id,r.version]);if(!updated)throw conflict();
   await this.command(q,updated,input.clientRequestId,'diagnostic',hash);return{preparation:present(updated),session:started.session,receipt:started.receipt,replayed:false};
  },this.lock(user));
 }
 async build(user:string,set:string,id:string,raw:unknown):Promise<PreparationBuildResult>{
  set=uuid.parse(set);id=uuid.parse(id);const input=commandSchema.parse(raw),hash=courseContentHash({set,id,expectedVersion:input.expectedVersion,action:'build'});
  return this.db.tx(async q=>{
   await requireVisibleSet(q,user,set);const r=await this.row(q,user,set,id,true),old=await this.receipt(q,user,input.clientRequestId,'build',hash),courses=new CourseService(this.db);
   if(old){if(old.preparation_id!==id||!r.formal_course_id)throw missing();return{preparation:present(r),course:await courses.getInTransaction(q,user,set,r.formal_course_id),replayed:true};}
   if(r.version!==input.expectedVersion)throw conflict();
   if(r.status==='built'){await this.command(q,r,input.clientRequestId,'build',hash);return{preparation:present(r),course:await courses.getInTransaction(q,user,set,r.formal_course_id!),replayed:true};}
   if(r.settings.diagnosticMode==='take'){
    const [diagnostic]=r.diagnostic_session_id?await q.query<{status:string}>('SELECT status FROM study_lesson_sessions WHERE id=$1 AND user_id=$2 AND preparation_id=$3 AND purpose=\'diagnostic\'',[r.diagnostic_session_id,user,id]):[];
    if(diagnostic?.status!=='completed')throw blocked('请先完成或明确跳过这两道短诊断，再生成正式课程。');
   }
   const {build}=await derivePreparationInTransaction(q,user,set,id),courseId=randomUUID();
   await q.query("INSERT INTO study_courses(id,user_id,study_set_id,learner_id,learner_card_version,version,title,template_id,source_kind,purpose,preparation_id) VALUES($1,$2,$3,$4,$5,1,$6,'segment-counting-v1','reviewed_template','formal',$7)",[courseId,user,set,r.learner_id,r.learner_card_version,build.template.title,id]);
   await q.query('INSERT INTO study_course_versions(course_id,user_id,study_set_id,version,content_snapshot,content_sha256) VALUES($1,$2,$3,1,$4,$5)',[courseId,user,set,JSON.stringify(build.template),courseContentHash(build.template)]);
   const [updated]=await q.query<PreparationRow>("UPDATE study_lesson_preparations SET version=version+1,status='built',formal_course_id=$2,adaptive_plan=$3,adaptive_plan_sha256=$4,updated_at=now() WHERE id=$1 AND version=$5 RETURNING *",[id,courseId,JSON.stringify(build.plan),courseContentHash(build.plan),r.version]);if(!updated)throw conflict();
   await q.query('INSERT INTO study_adaptive_course_plans(course_id,user_id,study_set_id,preparation_id,plan_snapshot,plan_sha256,mainline,pack_snapshot,pack_sha256,context_question_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[courseId,user,set,id,JSON.stringify(build.plan),courseContentHash(build.plan),JSON.stringify(build.mainline),JSON.stringify(build.pack),courseContentHash(build.pack),build.plan.contextQuestionId]);
   await this.command(q,updated,input.clientRequestId,'build',hash);return{preparation:present(updated),course:await courses.getInTransaction(q,user,set,courseId),replayed:false};
  },this.lock(user));
 }
}
