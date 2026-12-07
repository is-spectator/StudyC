import {randomUUID} from 'node:crypto';
import {REVIEWED_CLASSROOM_VERSION,hasReviewedClassroomRuntime} from '../market-courses/session-contracts.js';
import {z} from 'zod';
import type {Db,Queryable,Transaction} from '../db/db.js';
import {GenerationError} from '../generation/types.js';
import {requireActiveUser} from './identity.js';
import {ensureLearnerIdentity} from './learner-identity.js';
import {requireVisibleSet} from './set-visibility.js';
import {curriculumTaskDefinition,curriculumTemplateId} from '../teaching/curriculum-knowledge.js';
import {courseContentHash} from '../teaching/segment-course-template.js';
import {listCourseSummaries,getCourseDetail,buildCoursePlan,getStudentStep,getStepHelp,gradeStepAnswer,parseStepAnswer,type CourseId,type CoursePlan,type StudentStep,type AnswerGrade} from '../curriculum/index.js';

export type ClassroomActionName='submit'|'next'|'skip'|'pause'|'resume'|'request_help'|'ack_help'|'ask'|'not_understood'|'too_easy'|'interest';
export type ClassroomAnswer=Record<string,unknown>;
export interface ClassroomPreferences {presentationPreference:'show_first'|'try_first';density:'one_action'|'compact';source:'default'|'learner_card'|'session'}
export interface ClassroomReceipt {clientRequestId:string;action:'start'|ClassroomActionName;sessionVersion:number;appliedAt:string}
export interface ClassroomAttempt {id:string;stepId:string;number:number;first:boolean;answer:ClassroomAnswer;grade:AnswerGrade;helpLevel:'I'|'P'|'E'|'unknown';createdAt:string}
export interface ClassroomDelivery {id:string;helpId:string;level:'P'|'E';text:string;status:'issued'|'acknowledged';source:'reviewed_course'|'model';createdAt:string}
export interface ClassroomMessage {id:string;role:'user'|'assistant';text:string;source:'user'|'reviewed_course'|'model';createdAt:string}
export interface ClassroomSummary {id:string;courseId:string;courseVersion:number;title:string;learnerId:string|null;learnerCardVersion:number|null;version:number;status:'active'|'paused'|'completed';stepIndex:number;stepCount:number;preferences:ClassroomPreferences;progress:{submittedSteps:number;skippedSteps:number};feedback:[string,string,string];createdAt:string;updatedAt:string;completedAt:string|null}
export interface ClassroomView extends ClassroomSummary {currentStep:StudentStep|null;draft:ClassroomAnswer|null;attempts:ClassroomAttempt[];delivery:ClassroomDelivery|null;messages:ClassroomMessage[];capabilities:{canSubmit:boolean;canNext:boolean;canSkip:boolean;canPause:boolean;canResume:boolean;canRequestHelp:boolean};lastOperation:ClassroomReceipt|null}
export interface ClassroomResult {session:ClassroomView;receipt:ClassroomReceipt;replayed:boolean}
const uuid=z.uuid().transform(v=>v.toLowerCase()),positive=z.number().int().positive().max(2147483646);
const courseIdSchema=z.string().regex(/^[a-z][a-z0-9-]{1,79}$/),stepIdSchema=z.string().min(1).max(120);
const naturalText=z.string().transform(v=>v.replace(/\r\n/g,'\n')).pipe(z.string().min(1).max(1000).refine(v=>v.trim().length>0&&!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v),'文本包含不支持的字符。'));
const answerShape=z.record(z.string(),z.unknown());
const adultHelpSchema=z.enum(['none','access_only','math_hint','answer','unknown']);
const startSchema=z.object({clientRequestId:uuid,courseId:courseIdSchema,presentationPreference:z.enum(['show_first','try_first']).optional()}).strict();
const base=z.object({clientRequestId:uuid,expectedVersion:positive,stepId:stepIdSchema});
const actionSchema=z.discriminatedUnion('action',[
 base.extend({action:z.literal('submit'),answer:answerShape,adultHelp:adultHelpSchema.optional()}).strict(),base.extend({action:z.literal('pause'),draft:answerShape.nullable(),adultHelp:adultHelpSchema.optional()}).strict(),
 base.extend({action:z.literal('ask'),text:naturalText}).strict(),base.extend({action:z.literal('ack_help'),deliveryId:uuid}).strict(),
 ...(['next','skip','resume','request_help','not_understood','too_easy','interest'] as const).map(action=>base.extend({action:z.literal(action)}).strict()),
]);
type SessionRow={id:string;user_id:string;course_id:string;course_version:number;learner_id:string|null;learner_card_version:number|null;version:number;status:'active'|'paused'|'completed';step_index:number;step_ids:string[];content_snapshot:CoursePlan;content_sha256:string;preferences:ClassroomPreferences;draft:ClassroomAnswer|null;created_at:Date|string;updated_at:Date|string;completed_at:Date|string|null};
type AttemptRow={id:string;step_id:string;number:number;response:ClassroomAnswer;grade:AnswerGrade;help_level:ClassroomAttempt['helpLevel'];created_at:Date|string};
type DeliveryRow={id:string;help_id:string;level:'P'|'E';text:string;status:'issued'|'acknowledged';source:'reviewed_course'|'model';created_at:Date|string};
type EventRow={id:string;step_id:string;step_index:number;kind:string;data:Record<string,unknown>;created_at:Date|string};
type CommandRow={client_request_id:string;session_id:string;action:ClassroomReceipt['action'];request_digest:string;session_version:number;created_at:Date|string};
const iso=(v:Date|string)=>new Date(v).toISOString();
const missing=()=>new GenerationError('not_found','没有找到这门课程或课堂记录。');
const conflict=()=>new GenerationError('version_conflict','课堂已在另一页面变化，请读取最新记录后继续。');
const blocked=(message:string)=>new GenerationError('job_conflict',message);
const receipt=(r:CommandRow):ClassroomReceipt=>({clientRequestId:r.client_request_id,action:r.action,sessionVersion:r.session_version,appliedAt:iso(r.created_at)});

export class CourseClassroomService {
 constructor(private readonly db:Db){}
 private lock(user:string){return`studyc:lessons:${user}`}
 async market(user:string){return this.db.tx(async q=>{await requireActiveUser(q,user);return{items:listCourseSummaries()}})}
 async course(user:string,id:string){id=courseIdSchema.parse(id);return this.db.tx(async q=>{await requireActiveUser(q,user);const course=getCourseDetail(id);if(!course)throw missing();return{course}})}
 private async row(q:Queryable,user:string,id:string,allowUnboundMaterial=false){const [r]=await q.query<SessionRow>('SELECT * FROM study_classroom_sessions WHERE id=$1 AND user_id=$2',[id,user]);if(!r||hasReviewedClassroomRuntime(r.content_snapshot))throw missing();if(!allowUnboundMaterial&&r.course_id.startsWith('material-'))await this.requireMaterial(q,r);if(courseContentHash(r.content_snapshot)!==r.content_sha256)throw blocked('课程内容需要核对，作答记录已保留。');return r}
 private async requireMaterial(q:Queryable,r:SessionRow){
  const [source]=await q.query<{study_set_id:string;body:string;source_sha256:string;template_id:CourseId}>(`SELECT m.study_set_id,m.source_sha256,m.template_id,v.body FROM study_material_classrooms m JOIN study_material_versions v ON v.material_id=m.material_id AND v.version=m.material_version AND v.user_id=m.user_id AND v.study_set_id=m.study_set_id WHERE m.session_id=$1 AND m.user_id=$2 AND m.learner_id=$3 AND 'material-'||m.id::text=$4`,[r.id,r.user_id,r.learner_id,r.course_id]);
  if(!source)throw missing();await requireVisibleSet(q,r.user_id,source.study_set_id);
  if(courseContentHash(source.body)!==source.source_sha256)throw blocked('资料课程来源需要核对，已有记录仍然保留。');
  const {validateMaterialCoursePlan}=await import('../curriculum/material-course.js');
  if(!validateMaterialCoursePlan(r.content_snapshot,source.body,source.template_id))throw blocked('资料课程的题目尚不能可靠核对。');
 }
 private step(r:SessionRow){const id=r.step_ids[r.step_index];return id?getStudentStep(r.content_snapshot,id):null}
 private async event(q:Queryable,r:SessionRow,kind:string,data:Record<string,unknown>){const stepId=r.step_ids[Math.min(r.step_index,r.step_ids.length-1)]!;await q.query('INSERT INTO study_classroom_events(user_id,session_id,sequence,step_index,step_id,kind,data) VALUES($1,$2,(SELECT coalesce(max(sequence),0)+1 FROM study_classroom_events WHERE session_id=$2),$3,$4,$5,$6)',[r.user_id,r.id,Math.min(r.step_index,r.step_ids.length-1),stepId,kind,JSON.stringify(data)])}
 private async command(q:Queryable,user:string,key:string,digest:string){const [c]=await q.query<CommandRow>('SELECT * FROM study_classroom_commands WHERE user_id=$1 AND client_request_id=$2',[user,key]);if(c&&c.request_digest!==digest)throw new GenerationError('idempotency_conflict','同一次课堂请求内容已经变化，请核对原请求。');return c??null}
 private async saveCommand(q:Queryable,r:SessionRow,key:string,action:ClassroomReceipt['action'],digest:string){const [c]=await q.query<CommandRow>('INSERT INTO study_classroom_commands(user_id,client_request_id,session_id,action,request_digest,session_version) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[r.user_id,key,r.id,action,digest,r.version]);if(r.learner_id)await q.query('INSERT INTO study_curriculum_outbox(user_id,learner_id,session_id,session_version) VALUES($1,$2,$3,$4) ON CONFLICT(session_id,session_version) DO NOTHING',[r.user_id,r.learner_id,r.id,r.version]);return receipt(c!)}
 private deliveries(q:Queryable,r:SessionRow){return q.query<DeliveryRow>('SELECT * FROM study_classroom_deliveries WHERE session_id=$1 AND user_id=$2 AND step_index=$3 ORDER BY created_at,id',[r.id,r.user_id,r.step_index])}
 private parseAnswer(r:SessionRow,stepId:string,raw:unknown){try{return parseStepAnswer(r.content_snapshot,stepId,raw)}catch{throw new GenerationError('invalid_input','请按当前题目的选项、数字或图形方式保存答案。')}}
 private async enter(q:Queryable,r:SessionRow){
  const step=this.step(r);if(!step)return;await this.event(q,r,'step_presented',{stepId:step.id});
  const definition=r.content_snapshot.steps.find(s=>s.id===step.id)!;
  if(definition.phase==='instruction'){const text=step.text.join('\n'),helpId=step.id+':instruction';const [d]=await q.query<{id:string}>('INSERT INTO study_classroom_deliveries(user_id,session_id,step_index,step_id,help_id,level,text) VALUES($1,$2,$3,$4,$5,\'E\',$6) RETURNING id',[r.user_id,r.id,r.step_index,step.id,helpId,text]);await this.event(q,r,'help_issued',{deliveryId:d!.id,helpId,level:'E',text,source:'reviewed_course',targetStepId:definition.teachesStepId});}
 }
 private async issueNextHelp(q:Queryable,r:SessionRow,prefix=''){
  const deliveries=await this.deliveries(q,r);if(deliveries.some(d=>d.status==='issued'))throw blocked('有一条讲解等待显示确认，请先核对当前讲解。');
  const next=(['P','E'] as const).map(level=>getStepHelp(r.content_snapshot,r.step_ids[r.step_index]!,level)).find(help=>help&&!deliveries.some(d=>d.help_id===help.id));
  if(!next){await this.event(q,r,'assistant_message',{text:prefix+'本题的标准提示和讲解已经提供。可以继续保留你的找法、跳过本步，或休息后再学。',source:'reviewed_course'});return}
  const [d]=await q.query<{id:string}>('INSERT INTO study_classroom_deliveries(user_id,session_id,step_index,step_id,help_id,level,text) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[r.user_id,r.id,r.step_index,r.step_ids[r.step_index],next.id,next.level,next.text]);
  await this.event(q,r,'help_issued',{deliveryId:d!.id,helpId:next.id,level:next.level,text:next.text,source:'reviewed_course'});
  if(prefix)await this.event(q,r,'assistant_message',{text:prefix,source:'reviewed_course'});
 }
 private async view(q:Queryable,r:SessionRow):Promise<ClassroomView>{
  const currentStep=this.step(r),attempts=await q.query<AttemptRow>('SELECT * FROM study_classroom_attempts WHERE session_id=$1 AND user_id=$2 AND step_index=$3 ORDER BY number',[r.id,r.user_id,r.step_index]);
  const events=await q.query<EventRow>('SELECT * FROM study_classroom_events WHERE session_id=$1 AND user_id=$2 ORDER BY sequence',[r.id,r.user_id]);
  const deliveries=await this.deliveries(q,r),delivery=deliveries.at(-1);const [command]=await q.query<CommandRow>('SELECT * FROM study_classroom_commands WHERE session_id=$1 AND user_id=$2 ORDER BY session_version DESC,created_at DESC LIMIT 1',[r.id,r.user_id]);
  const submittedSteps=new Set(events.filter(e=>e.kind==='answer_submitted'&&e.data.observed!==false).map(e=>e.step_index)).size,skippedSteps=new Set(events.filter(e=>e.kind==='step_skipped').map(e=>e.step_index)).size;
  const feedback:[string,string,string]=[r.status==='completed'?'本次课程记录已保存。':`当前学习到第 ${Math.min(r.step_index+1,r.step_ids.length)} 步。`,submittedSteps?`已保留 ${submittedSteps} 步作答，首答与后来的订正分别记录。`:'目前还没有提交作答；跳过、读题或暂停都不判成不会。','之后还可以换个情境再观察，把需要的帮助继续保留。'];
  return{id:r.id,courseId:r.course_id,courseVersion:r.course_version,title:r.content_snapshot.summary.title,learnerId:r.learner_id,learnerCardVersion:r.learner_card_version,version:r.version,status:r.status,stepIndex:r.step_index,stepCount:r.step_ids.length,preferences:r.preferences,progress:{submittedSteps,skippedSteps},feedback,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at),completedAt:r.completed_at?iso(r.completed_at):null,currentStep,draft:r.draft&&Object.keys(r.draft).length?r.draft:null,attempts:attempts.map(a=>({id:a.id,stepId:a.step_id,number:a.number,first:a.number===1,answer:a.response,grade:a.grade,helpLevel:a.help_level,createdAt:iso(a.created_at)})),delivery:delivery?{id:delivery.id,helpId:delivery.help_id,level:delivery.level,text:delivery.text,status:delivery.status,source:delivery.source,createdAt:iso(delivery.created_at)}:null,messages:events.filter(e=>['user_message','assistant_message','help_issued'].includes(e.kind)&&e.step_index===r.step_index).map(e=>({id:e.id,role:e.kind==='user_message'?'user':'assistant',text:String(e.data.text??''),source:e.kind==='user_message'?'user':e.data.source==='model'?'model':'reviewed_course',createdAt:iso(e.created_at)})),capabilities:{canSubmit:r.status==='active'&&!!currentStep?.interaction&&!deliveries.some(d=>d.status==='issued'),canNext:r.status==='active'&&!deliveries.some(d=>d.status==='issued')&&(attempts.some(a=>['correct','incorrect'].includes(a.grade.status))||!!currentStep&&r.step_ids[r.step_index]!.endsWith(':example')||!!currentStep&&r.step_ids[r.step_index]!.endsWith(':finish')),canSkip:r.status==='active',canPause:r.status==='active',canResume:r.status==='paused',canRequestHelp:r.status==='active'&&!deliveries.some(d=>d.status==='issued')&&(['P','E'] as const).some(level=>{const h=getStepHelp(r.content_snapshot,r.step_ids[r.step_index]!,level);return h&&!deliveries.some(d=>d.help_id===h.id)})},lastOperation:command?receipt(command):null};
 }
 async list(user:string){return this.db.tx(async q=>{await requireActiveUser(q,user);const rows=await q.query<SessionRow>(`SELECT s.* FROM study_classroom_sessions s LEFT JOIN study_material_classrooms m ON m.session_id=s.id AND m.user_id=s.user_id LEFT JOIN study_set_lifecycle l ON l.study_set_id=m.study_set_id AND l.user_id=m.user_id WHERE s.user_id=$1 AND (s.content_snapshot->>'schemaVersion') IS DISTINCT FROM $2 AND (s.course_id NOT LIKE 'material-%' OR (m.id IS NOT NULL AND l.deleted_at IS NULL)) ORDER BY s.updated_at DESC,s.id DESC LIMIT 100`,[user,REVIEWED_CLASSROOM_VERSION]);const items:ClassroomSummary[]=[];for(const r of rows){const {currentStep,draft,attempts,delivery,messages,capabilities,lastOperation,...s}=await this.view(q,r);items.push(s)}return{items}},this.lock(user))}
 async getInTransaction(q:Queryable,user:string,id:string){await requireActiveUser(q,user);return this.view(q,await this.row(q,user,uuid.parse(id)))}
 async get(user:string,id:string){id=uuid.parse(id);return this.db.tx(async q=>{await requireActiveUser(q,user);return this.view(q,await this.row(q,user,id))},this.lock(user))}
 async operation(user:string,id:string,key:string){id=uuid.parse(id);key=uuid.parse(key);return this.db.tx(async q=>{await requireActiveUser(q,user);const r=await this.row(q,user,id);const [c]=await q.query<CommandRow>('SELECT * FROM study_classroom_commands WHERE user_id=$1 AND session_id=$2 AND client_request_id=$3',[user,id,key]);if(!c)throw missing();return{session:await this.view(q,r),receipt:receipt(c)}},this.lock(user))}
 async start(user:string,raw:unknown,options:{beforeCreate?:()=>void}={}):Promise<ClassroomResult>{const input=startSchema.parse(raw),digest=courseContentHash({action:'start',input});return this.db.tx(async q=>{await requireActiveUser(q,user);const old=await this.command(q,user,input.clientRequestId,digest);if(old){const r=await this.row(q,user,old.session_id);return{session:await this.view(q,r),receipt:receipt(old),replayed:true}}const detail=getCourseDetail(input.courseId);if(!detail)throw missing();const [open]=await q.query<SessionRow>("SELECT * FROM study_classroom_sessions WHERE user_id=$1 AND course_id=$2 AND status IN('active','paused')",[user,input.courseId]);if(open){if(input.presentationPreference&&input.presentationPreference!==open.preferences.presentationPreference)throw blocked('课堂已经开始，本次学习方式和原题保持不变。');const saved=await this.saveCommand(q,open,input.clientRequestId,'start',digest);return{session:await this.view(q,open),receipt:saved,replayed:true}}
 options.beforeCreate?.();
 const [learner]=await q.query<{id:string;version:number;fields:{presentationPreference:string|null;ageMonths:number|null}}>('SELECT id,version,fields FROM study_learners WHERE user_id=$1 FOR SHARE',[user]);
 const learnerId=await ensureLearnerIdentity(q,user);
 const preferences:ClassroomPreferences={presentationPreference:input.presentationPreference??(learner?.fields.presentationPreference==='try_first'?'try_first':'show_first'),density:learner?.fields.presentationPreference==='concise'||learner?.fields.ageMonths!==null&&learner?.fields.ageMonths!==undefined&&learner.fields.ageMonths>=108?'compact':'one_action',source:input.presentationPreference?'session':learner?'learner_card':'default'};
 const plan=buildCoursePlan(input.courseId,{presentationPreference:preferences.presentationPreference,density:preferences.density}),stepIds=plan.steps.map(step=>step.id),id=randomUUID();
 await q.query('INSERT INTO study_classroom_sessions(id,user_id,course_id,course_version,learner_id,learner_card_version,step_ids,content_snapshot,content_sha256,preferences) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,user,input.courseId,plan.courseVersion,learnerId,learner?.version??null,JSON.stringify(stepIds),JSON.stringify(plan),courseContentHash(plan),JSON.stringify(preferences)]);
 const r=await this.row(q,user,id);await this.event(q,r,'started',{preferences,learnerId:r.learner_id,learnerCardVersion:r.learner_card_version});await this.enter(q,r);const saved=await this.saveCommand(q,r,input.clientRequestId,'start',digest);return{session:await this.view(q,r),receipt:saved,replayed:false};},this.lock(user))}
 /** The material service verifies source and plan before entering this transaction.
  * It binds the created classroom to that immutable source before commit. */
 async startMaterialInTransaction(q:Transaction,user:string,plan:CoursePlan,clientRequestId:string):Promise<ClassroomResult>{
  await requireActiveUser(q,user);uuid.parse(clientRequestId);
  if(!/^material-[0-9a-f-]{36}$/.test(plan.courseId)||!plan.materialOrigin)throw new GenerationError('invalid_input','资料课程必须有可核验的来源。');
  const digest=courseContentHash({action:'start_material',plan});
  const old=await this.command(q,user,clientRequestId,digest);if(old)return{session:await this.getInTransaction(q,user,old.session_id),receipt:receipt(old),replayed:true};
  const [card]=await q.query<{version:number}>('SELECT version FROM study_learners WHERE user_id=$1 FOR SHARE',[user]),learnerId=await ensureLearnerIdentity(q,user);
  const preferences:ClassroomPreferences={presentationPreference:plan.presentationPreference,density:plan.density,source:'session'},id=randomUUID();
  await q.query('INSERT INTO study_classroom_sessions(id,user_id,course_id,course_version,learner_id,learner_card_version,step_ids,content_snapshot,content_sha256,preferences) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,user,plan.courseId,plan.courseVersion,learnerId,card?.version??null,JSON.stringify(plan.steps.map(step=>step.id)),JSON.stringify(plan),courseContentHash(plan),JSON.stringify(preferences)]);
  const r=await this.row(q,user,id,true);await this.event(q,r,'started',{preferences,learnerId,learnerCardVersion:r.learner_card_version,source:'uploaded_material'});await this.enter(q,r);
  const saved=await this.saveCommand(q,r,clientRequestId,'start',digest);return{session:await this.view(q,r),receipt:saved,replayed:false};
 }
 async getAiContext(user:string,id:string){id=uuid.parse(id);return this.db.tx(async q=>{await requireActiveUser(q,user);const r=await this.row(q,user,id),view=await this.view(q,r);if(r.status!=='active'||!view.currentStep)throw blocked('请先恢复当前课堂，再提问。');if((await this.deliveries(q,r)).some(d=>d.status==='issued'))throw blocked('请先确认当前讲解已经显示，再向 AI 提问。');const [card]=r.learner_id?await q.query<{fields:{ageMonths:number|null;readingSupport:'self_read'|'adult_read'|null}}>('SELECT fields FROM study_learner_card_versions WHERE learner_id=$1 AND user_id=$2 AND version=$3',[r.learner_id,user,r.learner_card_version]):[];const body={sessionId:r.id,courseId:r.course_id,courseVersion:r.course_version,courseTitle:r.content_snapshot.summary.title,sessionVersion:r.version,stepId:view.currentStep.id,step:view.currentStep,currentAnswers:view.attempts,deliveredHelp:(await this.deliveries(q,r)).filter(d=>d.status==='acknowledged').map(d=>({id:d.id,level:d.level,text:d.text,source:d.source})),profile:{ageMonths:card?.fields.ageMonths??null,readingSupport:card?.fields.readingSupport??null,presentationPreference:r.preferences.presentationPreference,density:r.preferences.density}};return{...body,sha256:courseContentHash(body)}},this.lock(user))}
 /** Internal queue apply only: the caller must first prove the model turn/job
  * owner and terminal result. This method owns the classroom CAS/exposure. */
 async issueExternalExplanation(user:string,id:string,raw:unknown,hooks:{beforeIssue?:(q:Transaction)=>Promise<void>;afterIssue?:(q:Transaction,info:{receipt:ClassroomReceipt;deliveryId:string;sessionVersion:number})=>Promise<void>}={}):Promise<ClassroomResult>{id=uuid.parse(id);const input=z.object({clientRequestId:uuid,expectedVersion:positive,stepId:stepIdSchema,text:z.string().transform(v=>v.replace(/\r\n/g,'\n')).pipe(z.string().min(1).max(6000).refine(v=>v.trim().length>0&&!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v))),turnId:uuid}).strict().parse(raw),digest=courseContentHash({action:'model_explanation',id,input});return this.db.tx(async q=>{await requireActiveUser(q,user);let r=await this.row(q,user,id);const old=await this.command(q,user,input.clientRequestId,digest);if(old){if(old.session_id!==id)throw missing();return{session:await this.view(q,r),receipt:receipt(old),replayed:true}}if(r.version!==input.expectedVersion||r.step_ids[r.step_index]!==input.stepId)throw conflict();if(r.status!=='active')throw blocked('课堂已暂停或结束，这段解释没有显示。');await hooks.beforeIssue?.(q);if((await this.deliveries(q,r)).some(d=>d.status==='issued'))throw blocked('请先核对已经发出的解释，再显示新内容。');const [d]=await q.query<{id:string}>("INSERT INTO study_classroom_deliveries(user_id,session_id,step_index,step_id,help_id,level,text,source,external_turn_id) VALUES($1,$2,$3,$4,$5,'E',$6,'model',$7) RETURNING id",[user,id,r.step_index,input.stepId,'model:'+input.turnId,input.text,input.turnId]);await this.event(q,r,'help_issued',{deliveryId:d!.id,helpId:'model:'+input.turnId,level:'E',text:input.text,turnId:input.turnId,source:'model'});const changed=await q.query('UPDATE study_classroom_sessions SET version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND version=$3 RETURNING id',[id,user,r.version]);if(!changed.length)throw conflict();r=await this.row(q,user,id);const saved=await this.saveCommand(q,r,input.clientRequestId,'request_help',digest);await hooks.afterIssue?.(q,{receipt:saved,deliveryId:d!.id,sessionVersion:r.version});return{session:await this.view(q,r),receipt:saved,replayed:false}},this.lock(user))}
 async act(user:string,id:string,raw:unknown):Promise<ClassroomResult>{id=uuid.parse(id);const input=actionSchema.parse(raw),digest=courseContentHash({id,input});return this.db.tx(async q=>{await requireActiveUser(q,user);let r=await this.row(q,user,id);const old=await this.command(q,user,input.clientRequestId,digest);if(old){if(old.session_id!==id)throw missing();return{session:await this.view(q,r),receipt:receipt(old),replayed:true}}if(r.version!==input.expectedVersion||r.step_ids[r.step_index]!==input.stepId)throw conflict();if(r.status==='completed'||input.action==='resume'&&r.status!=='paused'||input.action!=='resume'&&r.status!=='active')throw blocked('课堂已暂停或结束，请核对当前状态。');
 let index=r.step_index,status:SessionRow['status']=r.status,draft=r.draft;
 if(input.action==='submit'){
  const parsed=this.parseAnswer(r,input.stepId,input.answer),answer=parsed??{},view=await this.view(q,r);if(!view.capabilities.canSubmit)throw blocked('请先确认讲解已经显示。');
  const [count]=await q.query<{n:number}>('SELECT count(*)::integer AS n FROM study_classroom_attempts WHERE session_id=$1 AND user_id=$2 AND step_index=$3',[id,user,r.step_index]);if((count?.n??0)>=50)throw new GenerationError('quota_exceeded','本题作答记录已很多，请保存后继续下一步。');
  const deliveries=await this.deliveries(q,r),[prior]=await q.query<{help:boolean;answer:boolean}>('SELECT EXISTS(SELECT 1 FROM study_classroom_deliveries d JOIN study_classroom_sessions s ON s.id=d.session_id WHERE d.user_id=$1 AND s.course_id=$2 AND d.step_id=$3 AND d.session_id<>$4) AS help,EXISTS(SELECT 1 FROM study_classroom_attempts a JOIN study_classroom_sessions s ON s.id=a.session_id WHERE a.user_id=$1 AND s.course_id=$2 AND a.step_id=$3 AND a.session_id<>$4) AS answer',[user,r.course_id,input.stepId,id]);
  const taught=await q.query<DeliveryRow>(`SELECT d.* FROM study_classroom_deliveries d JOIN study_classroom_events e ON e.session_id=d.session_id AND e.data->>'deliveryId'=d.id::text JOIN study_classroom_sessions s ON s.id=d.session_id WHERE d.user_id=$1 AND s.course_id=$2 AND e.kind='help_issued' AND e.data->>'targetStepId'=$3`,[user,r.course_id,input.stepId]);
  const directHistory=await q.query<DeliveryRow>('SELECT d.* FROM study_classroom_deliveries d JOIN study_classroom_sessions s ON s.id=d.session_id WHERE d.user_id=$1 AND s.course_id=$2 AND d.step_id=$3',[user,r.course_id,input.stepId]);
  const [shownBefore]=await q.query('SELECT e.id FROM study_classroom_events e JOIN study_classroom_sessions s ON s.id=e.session_id WHERE e.user_id=$1 AND s.course_id=$2 AND e.step_id=$3 AND e.session_id<>$4 AND e.kind=\'step_presented\' LIMIT 1',[user,r.course_id,input.stepId,id]);
  const template=curriculumTemplateId(r.content_snapshot);
  const shapeTeaching=template==='solid-shapes-v1'?await q.query<DeliveryRow>("SELECT * FROM study_classroom_deliveries WHERE user_id=$1 AND session_id=$2 AND step_id='solid-shapes-v1:example'",[user,id]):[];
  const intrinsic=template?curriculumTaskDefinition(r.content_snapshot,template,input.stepId)?.intrinsicHelp:'I';
  const helpFacts=[...deliveries,...taught,...directHistory,...shapeTeaching];
  const systemLevel:ClassroomAttempt['helpLevel']=helpFacts.some(d=>d.status==='acknowledged'&&d.level==='E')?'E':helpFacts.some(d=>d.status==='issued'&&d.level==='E')?'unknown':helpFacts.some(d=>d.status==='acknowledged'&&d.level==='P')?'P':helpFacts.some(d=>d.status==='issued')||prior?.answer||shownBefore||!!count?.n?'unknown':'I';
  const previousAdult=await q.query<{data:{adultHelp?:string}}>("SELECT data FROM study_classroom_events WHERE user_id=$1 AND session_id=$2 AND step_index=$3 AND kind IN('adult_help_reported','answer_submitted')",[user,id,r.step_index]);
  const adultHelp=input.adultHelp??'unknown',adultFacts=[adultHelp,...previousAdult.map(e=>{const fact=adultHelpSchema.safeParse(e.data.adultHelp);return fact.success?fact.data:'unknown';})];
  const level:ClassroomAttempt['helpLevel']=systemLevel==='E'||adultFacts.includes('answer')?'E':systemLevel==='P'||adultFacts.includes('math_hint')||intrinsic==='P'?'P':systemLevel==='unknown'||adultFacts.includes('unknown')?'unknown':'I';
  const grade=gradeStepAnswer(r.content_snapshot,input.stepId,parsed),number=(count?.n??0)+1;
  const [a]=await q.query<{id:string}>('INSERT INTO study_classroom_attempts(user_id,session_id,step_index,step_id,number,response,grade,help_level) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',[user,id,r.step_index,input.stepId,number,JSON.stringify(answer),JSON.stringify(grade),level]);
  await this.event(q,r,'answer_submitted',{attemptId:a!.id,number,first:number===1,helpLevel:level,adultHelp,evidenceVersion:'ks-004.curriculum.v1',observed:['correct','incorrect'].includes(grade.status)});draft=answer;
 }else if(input.action==='ack_help'){
  const d=(await this.deliveries(q,r)).find(d=>d.id===input.deliveryId);if(!d||d.status!=='issued')throw blocked('这条讲解不属于当前待显示内容。');await q.query("UPDATE study_classroom_deliveries SET status='acknowledged',acknowledged_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND status='issued'",[d.id,user]);await this.event(q,r,'help_acknowledged',{deliveryId:d.id,level:d.level});
 }else if(['request_help','not_understood','interest','ask'].includes(input.action)){
  const [count]=await q.query<{n:number}>("SELECT count(*)::integer AS n FROM study_classroom_events WHERE session_id=$1 AND user_id=$2 AND kind='user_message'",[id,user]);if((count?.n??0)>=100)throw new GenerationError('quota_exceeded','本课提问记录已很多，请保留记录后稍后继续。');
  if(input.action==='ask'){
   await this.event(q,r,'user_message',{text:input.text});
   // Free-form questions remain visible. This mode does not pretend that a
   // catalogue hint is a generated answer to arbitrary input.
   const text=input.text.toLowerCase();
   if(/休息|累了|停一下|break|tired/.test(text)){status='paused';await this.event(q,r,'assistant_message',{text:'先休息一下。当前位置和作答已保存，回来可继续。',source:'reviewed_course'});await this.event(q,r,'paused',{reason:'child_requested_rest'});}
   else if(/不懂|不会|怎么|为什么|提示|讲解|help|understand|why|how/.test(text))await this.issueNextHelp(q,r,'我先给你当前这一小步的标准课程提示。');
   else await this.event(q,r,'assistant_message',{text:'我记下了你的问题。当前是标准课程讲解模式，还不能即时生成自由问答。你可以点“没看懂”查看本步提示，或继续尝试；问题原话会保留。',source:'reviewed_course'});
  }else await this.issueNextHelp(q,r,input.action==='not_understood'?'我们放慢一点，只看当前这一步。':input.action==='interest'?'有兴趣就把当前这一步再看仔细一点，接着试一试。':'');
 }else if(input.action==='pause'){
  draft=input.draft===null?null:this.parseAnswer(r,input.stepId,input.draft);if(input.adultHelp&&['math_hint','answer','unknown'].includes(input.adultHelp))await this.event(q,r,'adult_help_reported',{adultHelp:input.adultHelp,source:'parent_report',action:'pause'});status='paused';await this.event(q,r,'paused',{draft});
 }else if(input.action==='resume'){status='active';await this.event(q,r,'resumed',{});
 }else{
  if(input.action==='next'&&!(await this.view(q,r)).capabilities.canNext)throw blocked('先保留一次尝试，或明确选择跳过本步。');
  if(input.action==='skip'||input.action==='too_easy')await this.event(q,r,'step_skipped',{reason:input.action==='too_easy'?'child_reports_too_easy':'explicit_skip',observation:'unobserved'});
  else await this.event(q,r,'step_advanced',{});
  index++;draft=null;if(index===r.step_ids.length)status='completed';
 }
 const rows=await q.query("UPDATE study_classroom_sessions SET version=version+1,status=$4,step_index=$5,draft=$6,updated_at=clock_timestamp(),completed_at=CASE WHEN $4='completed' THEN clock_timestamp() ELSE NULL END WHERE id=$1 AND user_id=$2 AND version=$3 RETURNING id",[id,user,r.version,status,index,draft===null?null:JSON.stringify(draft)]);if(!rows.length)throw conflict();r=await this.row(q,user,id);
 if(r.step_ids[r.step_index]!==input.stepId&&r.status!=='completed')await this.enter(q,r);
 if(r.status==='completed')await this.event(q,r,'completed',{message:'本次记录已保存，进度不等于掌握。'});
 const saved=await this.saveCommand(q,r,input.clientRequestId,input.action,digest);return{session:await this.view(q,r),receipt:saved,replayed:false};},this.lock(user))}
}
