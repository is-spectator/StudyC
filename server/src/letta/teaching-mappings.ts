import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db, Queryable, Transaction } from '../db/db.js';
import { GenerationError, type ClaimedGeneration, type GenerationStatus } from '../generation/types.js';
import { requireVisibleSet } from '../services/set-visibility.js';
import { LettaMappings } from './mappings.js';
import { courseContentHash, studentStep, type ReviewedCourseTemplate } from '../teaching/segment-course-template.js';
import { canOfferIndependentTry, createTeachingSnapshot, validateTeachingSnapshot, type TeachingResult, type TeachingSnapshot } from '../teaching/agent-contracts.js';
import type { createSegmentLessonPack, QID } from '../teaching/segment-lesson-pack.js';
import { readKnowledgeGuidance } from "../services/knowledge-teaching-context.js";
import type { AdaptivePlan } from "../teaching/adaptive-segment-course.js";
import type { LearnerFields } from '../services/learner.js';
import type { LessonAttempt, LessonDelivery, LessonDraft } from '../teaching/lesson-session-contracts.js';

const lock='studyc:generations', uuid=z.uuid();
const canonical=z.string().min(1).max(256).regex(/^[A-Za-z0-9._:-]+$/);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict=()=>new GenerationError('job_conflict','课堂或教学记忆已经变化，请核对当前课堂后重试。');
const missing=()=>new GenerationError('not_found','没有找到这项教学记录。');
export type TeachingAgentBinding={id:string;user_id:string;learner_id:string;role:'teaching';epoch:number;runtime_id:string;external_agent_id:string|null;status:'intent'|'ready'|'retired'};
export type TeachingConversationMapping={id:string;user_id:string;epoch:number;runtime_id:string;agent_binding_id:string;study_set_id:string;lesson_session_id:string;context_version:number;active:boolean;status:'intent'|'ready'|'unknown'|'retired';external_conversation_id:string|null};
export type TeachingTurnMapping={id:string;job_id:string;user_id:string;study_set_id:string;learner_id:string;epoch:number;agent_binding_id:string;session_id:string;session_version:number;course_id:string;course_version:number;learner_card_version:number;step_index:number;question_id:string;context_snapshot:TeachingSnapshot;context_sha256:string;disposition:'active'|'discarded'|'delivered';delivery_id:string|null;delivered_session_version:number|null;created_at:Date|string;updated_at:Date|string};
export type TeachingTurnWithJob=TeachingTurnMapping&{job_status:GenerationStatus;result:TeachingResult|null;current_attempt_id:string|null;error_code:string|null};
export type TeachingSubmissionMapping={id:string;user_id:string;epoch:number;runtime_id:string;conversation_id:null;teaching_conversation_id:string;teaching_context_sha256:string;source_scope_sha256:null;execution_kind:'teaching';study_set_id:string;job_id:string;attempt_id:string;otid:string;request_sha256:string;status:string;run_ids:string[];checkpoint:Record<string,unknown>};
type Session={id:string;user_id:string;study_set_id:string;learner_id:string;learner_card_version:number;course_id:string;course_version:number;version:number;status:'active'|'paused'|'completed';step_index:number;mainline:QID[];context_question_id:'I01'|'I02';content_snapshot:ReviewedCourseTemplate;content_sha256:string;pack_snapshot:ReturnType<typeof createSegmentLessonPack>;pack_sha256:string;adaptation_snapshot:AdaptivePlan|null};

async function readTeachingQuestionExposure(q:Queryable,user:string,learner:string,session:string,question:QID):Promise<{questionSeen:boolean;graphSeen:boolean}>{
  // Stored fingerprints reflect the actual classroom prompt/graph. Exclude only
  // its initial display; another classroom or prior step is a real exposure even
  // when no answer was submitted. These facts can change without changing the
  // learner's deduplicated knowledge-evidence digest.
  const [presented]=await q.query<{id:string;question_fingerprint:string;graph_fingerprint:string|null}>("SELECT id,question_fingerprint,graph_fingerprint FROM study_lesson_events WHERE user_id=$1 AND learner_id=$2 AND session_id=$3 AND question_id=$4 AND kind='step_presented' ORDER BY sequence LIMIT 1",[user,learner,session,question]);
  if(!presented)throw conflict();
  const [exposure]=await q.query<{questionSeen:boolean;graphSeen:boolean}>(`SELECT coalesce(bool_or(e.question_fingerprint=$4),false) AS "questionSeen",coalesce(bool_or($5::text IS NOT NULL AND e.graph_fingerprint=$5),false) AS "graphSeen"
    FROM study_lesson_events e WHERE e.user_id=$1 AND e.learner_id=$2 AND e.id<>$3
    AND (e.question_fingerprint=$4 OR ($5::text IS NOT NULL AND e.graph_fingerprint=$5))
    AND (e.exposure_level IS NOT NULL OR e.kind='answer_submitted' OR
      CASE WHEN e.kind IN('paused','step_skipped') THEN e.data->'draft'->>'adultHelp' ELSE e.data->>'adultHelp' END IN('math_hint','answer','unknown'))`,[user,learner,presented.id,presented.question_fingerprint,presented.graph_fingerprint]);
  return exposure!;
}

/** Private teaching identity, independent of the material QA canonical agent. */
export class TeachingMappings {
  constructor(private readonly db:Db,private readonly now=()=>new Date()){}
  async ensureBindingInTransaction(q:Transaction,user:string,learner:string,expectedEpoch?:number):Promise<TeachingAgentBinding>{
    uuid.parse(learner);
    const runtime=await new LettaMappings(this.db).runtimeInTransaction(q,user);
    if(expectedEpoch!==undefined&&runtime.epoch!==expectedEpoch)throw conflict();
    if(!(await q.query('SELECT epoch FROM study_memory_epochs WHERE user_id=$1 AND epoch=$2 AND state=\'active\' FOR SHARE',[user,runtime.epoch])).length)throw conflict();
    if(!(await q.query('SELECT id FROM study_learners WHERE id=$1 AND user_id=$2',[learner,user])).length)throw missing();
    const [created]=await q.query<TeachingAgentBinding>(`INSERT INTO study_teaching_agent_bindings(user_id,learner_id,epoch,runtime_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,learner_id,role,epoch) DO NOTHING RETURNING *`,[user,learner,runtime.epoch,runtime.id]);
    const binding=created??(await q.query<TeachingAgentBinding>('SELECT * FROM study_teaching_agent_bindings WHERE user_id=$1 AND learner_id=$2 AND epoch=$3',[user,learner,runtime.epoch]))[0]!;
    if(binding.status==='retired')throw conflict();
    return binding;
  }
  async ensureBinding(user:string,learner:string,epoch:number){return this.db.tx(q=>this.ensureBindingInTransaction(q,user,learner,epoch),lock)}
  async bindAgent(user:string,id:string,external:string){
    uuid.parse(id);canonical.parse(external);
    return this.db.tx(async q=>{
      const epoch=await new LettaMappings(this.db).epochInTransaction(q,user);
      const [binding]=await q.query<TeachingAgentBinding>('SELECT * FROM study_teaching_agent_bindings WHERE id=$1 AND user_id=$2 AND epoch=$3 AND status<>\'retired\'',[id,user,epoch]);
      if(!binding)throw missing();
      if(binding.external_agent_id!==null&&binding.external_agent_id!==external)throw conflict();
      const [r]=await q.query('SELECT id FROM study_letta_runtimes WHERE id=$1 AND user_id=$2 AND external_agent_id=$3',[binding.runtime_id,user,external]);
      if(r)throw conflict();
      return(await q.query<TeachingAgentBinding>("UPDATE study_teaching_agent_bindings SET external_agent_id=$2,status='ready',updated_at=now() WHERE id=$1 RETURNING *",[id,external]))[0]!;
    },lock);
  }
  async buildContextInTransaction(q:Transaction,user:string,set:string,sessionId:string,expectedVersion:number):Promise<TeachingSnapshot>{
    await requireVisibleSet(q,user,set);
    const epoch=await new LettaMappings(this.db).epochInTransaction(q,user);
    const [activeEpoch]=await q.query('SELECT epoch FROM study_memory_epochs WHERE user_id=$1 AND epoch=$2 AND state=\'active\' FOR SHARE',[user,epoch]);
    if(!activeEpoch)throw conflict();
    const [s]=await q.query<Session>('SELECT * FROM study_lesson_sessions WHERE id=$1 AND user_id=$2 AND study_set_id=$3 FOR UPDATE',[sessionId,user,set]);
    if(!s)throw missing();
    if((s as Session & {purpose?:string}).purpose==='diagnostic')throw new GenerationError('job_conflict','短诊断先保留自己的想法；需要时可使用标记在案的标准提示，教学 Agent 在正式课中开放。');
    if(s.version!==expectedVersion)throw new GenerationError('version_conflict','课堂已变化，请重新读取后请求教学帮助。');
    if(s.status!=='active')throw conflict();
    if(courseContentHash(s.content_snapshot)!==s.content_sha256||courseContentHash(s.pack_snapshot)!==s.pack_sha256)throw conflict();
    const question=s.mainline[s.step_index]!,step=studentStep(s.content_snapshot,question),pack=s.pack_snapshot[question];
    if(!step||!pack)throw conflict();
    const bindings=await this.ensureBindingInTransaction(q,user,s.learner_id,epoch);
    const [card]=await q.query<{version:number;fields:LearnerFields;source:'parent';confirmed:true}>('SELECT version,fields,source,confirmed FROM study_learners WHERE id=$1 AND user_id=$2 AND confirmed FOR SHARE',[s.learner_id,user]);
    if(!card)throw conflict();
    const attempts=await q.query<{id:string;question_id:string;number:number;response:LessonDraft;help_snapshot:LessonAttempt['helpSnapshot'];checks:LessonAttempt['checks'];submitted_at:Date|string}>('SELECT * FROM study_lesson_attempts WHERE session_id=$1 AND user_id=$2 AND step_index=$3 ORDER BY number',[sessionId,user,s.step_index]);
    const deliveries=await q.query<{id:string;help_id:string;kind:LessonDelivery['kind'];level:'P'|'E';text:string;status:LessonDelivery['status']}>('SELECT * FROM study_lesson_deliveries WHERE session_id=$1 AND user_id=$2 AND step_index=$3 ORDER BY created_at,id',[sessionId,user,s.step_index]);
    if(deliveries.some(d=>d.status==='issued'))throw conflict();
    const next=pack.hints.find(h=>!deliveries.some(d=>d.help_id===h.id));
    const [seq]=await q.query<{n:number}>('SELECT coalesce(max(sequence),0)::integer AS n FROM study_lesson_events WHERE session_id=$1',[sessionId]);
    const events=await q.query<{id:string;sequence:number;question_id:string;kind:'help_issued'|'help_acknowledged'|'adult_help_reported';data:Record<string,unknown>;exposure_level:string|null}>('SELECT * FROM study_lesson_events WHERE session_id=$1 AND user_id=$2 AND kind IN(\'help_issued\',\'help_acknowledged\',\'adult_help_reported\') ORDER BY sequence',[sessionId,user]);
    // The classroom projection includes append-only late-exposure decisions.
    // Do not tell the Agent an already-seen practice graph is a fresh assessment
    // merely because its original, immutable course template used that label.
    const {LessonSessionService}=await import('../services/lesson-sessions.js');
    const projected=(await new LessonSessionService(this.db).getInTransaction(q,user,set,sessionId)).currentStep;
    if(!projected||projected.id!==question)throw conflict();
    const exposure=await readTeachingQuestionExposure(q,user,s.learner_id,sessionId,question);
    const lastDelivery=deliveries.at(-1);
    const knowledgeContext=await readKnowledgeGuidance(q,user,s.learner_id,{currentQuestionId:question,now:this.now()});
    const initial=createTeachingSnapshot({schemaVersion:1,protocolVersion:'letta-teaching-v1',promptVersion:'lesson-turn-v1',
      scope:{userId:user,studySetId:set,learnerId:s.learner_id,epoch,bindingId:bindings.id,sessionId,sessionVersion:s.version,courseId:s.course_id,courseVersion:s.course_version,questionId:question,questionVersion:1,learnerCardVersion:card.version},
      learnerCard:card,knowledgeContext,
      lesson:{status:s.status,step:projected,attempts:attempts.map(a=>({id:a.id,questionId:a.question_id,number:a.number,first:a.number===1,response:a.response,helpSnapshot:a.help_snapshot,checks:a.checks,submittedAt:new Date(a.submitted_at).toISOString()})),delivery:lastDelivery?{deliveryId:lastDelivery.id,helpId:lastDelivery.help_id,kind:lastDelivery.kind,level:lastDelivery.level,text:lastDelivery.text,status:lastDelivery.status}:null},
      evidence:{throughSequence:seq!.n,currentQuestionExposure:exposure,helpEvents:events.map(e=>({id:e.id,sequence:e.sequence,questionId:e.question_id,kind:e.kind,helpId:typeof e.data.helpId==='string'?e.data.helpId:null,level:e.kind==='adult_help_reported'?null:e.exposure_level==='P'||e.exposure_level==='E'?e.exposure_level:typeof e.data.level==='string'&&(e.data.level==='P'||e.data.level==='E')?e.data.level:null,adultHelp:typeof e.data.adultHelp==='string'?e.data.adultHelp as LessonDraft['adultHelp']:null}))},
      ...(s.adaptation_snapshot ? {teachingVariant:s.adaptation_snapshot.teachingVariant} : {}),
      allowedHelp:next?[next]:[],allowedActions:[...(next?[{type:'show_approved_help' as const,helpId:next.id}]:[]),{type:'offer_pause'}],
    });
    const {snapshotSha256:_initialHash,...body}=initial;
    body.allowedActions.push(...knowledgeContext.candidates.map(candidate=>({type:'schedule_practice' as const,candidateId:candidate.id})));
    if(canOfferIndependentTry(initial))body.allowedActions.push({type:'offer_independent_try'});
    return createTeachingSnapshot(body);
  }
  async freezeTurnInTransaction(q:Transaction,user:string,set:string,jobId:string,snapshot:TeachingSnapshot):Promise<TeachingTurnMapping>{
    const context=validateTeachingSnapshot(snapshot),s=context.scope;
    if(s.userId!==user||s.studySetId!==set)throw conflict();
    const [session]=await q.query<{step_index:number}>('SELECT step_index FROM study_lesson_sessions WHERE id=$1 AND user_id=$2 AND version=$3',[s.sessionId,user,s.sessionVersion]);
    if(!session)throw conflict();
    return(await q.query<TeachingTurnMapping>(`INSERT INTO study_lesson_agent_turns(job_id,user_id,study_set_id,learner_id,epoch,agent_binding_id,session_id,session_version,course_id,course_version,learner_card_version,step_index,question_id,context_snapshot,context_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,[jobId,user,set,s.learnerId,s.epoch,s.bindingId,s.sessionId,s.sessionVersion,s.courseId,s.courseVersion,s.learnerCardVersion,session.step_index,s.questionId,JSON.stringify(context),context.snapshotSha256]))[0]!;
  }
  async getTurnInTransaction(q:Queryable,user:string,set:string,sessionId:string,turnId:string):Promise<TeachingTurnWithJob>{
    await requireVisibleSet(q,user,set);
    const [turn]=await q.query<TeachingTurnWithJob>(`SELECT t.*,j.status AS job_status,j.result,j.current_attempt_id,j.error_code FROM study_lesson_agent_turns t JOIN study_generation_jobs j ON j.id=t.job_id AND j.user_id=t.user_id AND j.study_set_id=t.study_set_id WHERE t.id=$1 AND t.user_id=$2 AND t.study_set_id=$3 AND t.session_id=$4`,[turnId,user,set,sessionId]);
    if(!turn)throw missing();return turn;
  }
  async frozenInTransaction(q:Transaction,claim:ClaimedGeneration):Promise<TeachingTurnMapping>{
    await requireVisibleSet(q,claim.userId,claim.studySetId);
    const context=validateTeachingSnapshot(claim.snapshot.teaching);
    const [turn]=await q.query<TeachingTurnMapping>('SELECT * FROM study_lesson_agent_turns WHERE job_id=$1 AND user_id=$2 AND study_set_id=$3',[claim.jobId,claim.userId,claim.studySetId]);
    if(!turn||claim.snapshot.schemaVersion!==4||claim.snapshot.promptVersion!=='lesson-turn-v1'||claim.snapshot.sources.length||context.snapshotSha256!==turn.context_sha256||courseContentHash(context)!==courseContentHash(turn.context_snapshot))throw conflict();
    const [live]=await q.query(`SELECT t.id FROM study_lesson_agent_turns t JOIN study_memory_epochs e ON e.user_id=t.user_id AND e.epoch=t.epoch JOIN study_lesson_sessions l ON l.id=t.session_id JOIN study_learners k ON k.id=t.learner_id AND k.user_id=t.user_id WHERE t.id=$1 AND t.disposition='active' AND e.state='active' AND l.status='active' AND l.version=t.session_version AND l.step_index=t.step_index AND l.mainline->>l.step_index=t.question_id AND k.version=t.learner_card_version`,[turn.id]);
    if(!live)throw conflict();
    await assertKnowledgeContextCurrent(q,context);
    return turn;
  }
  async getFrozen(claim:ClaimedGeneration){return this.db.tx(q=>this.frozenInTransaction(q,claim),lock)}
  async ensureConversation(claim:ClaimedGeneration,options:{rotate?:boolean}={}):Promise<TeachingConversationMapping>{
    return this.db.tx(async q=>{
      const turn=await this.frozenInTransaction(q,claim),binding=await this.ensureBindingInTransaction(q,claim.userId,turn.learner_id,turn.epoch);
      if(binding.status!=='ready'||!binding.external_agent_id)throw conflict();
      const [old]=await q.query<TeachingConversationMapping>('SELECT * FROM study_teaching_conversations WHERE lesson_session_id=$1 AND epoch=$2 AND active',[turn.session_id,turn.epoch]);
      if(old&&!options.rotate)return old;
      if(old)await q.query("UPDATE study_teaching_conversations SET active=false,status='retired',updated_at=now() WHERE id=$1",[old.id]);
      const [last]=await q.query<{n:number}>('SELECT coalesce(max(context_version),0)::integer AS n FROM study_teaching_conversations WHERE lesson_session_id=$1 AND epoch=$2',[turn.session_id,turn.epoch]);
      return(await q.query<TeachingConversationMapping>('INSERT INTO study_teaching_conversations(user_id,epoch,runtime_id,agent_binding_id,study_set_id,lesson_session_id,context_version) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[claim.userId,turn.epoch,binding.runtime_id,binding.id,claim.studySetId,turn.session_id,last!.n+1]))[0]!;
    },lock);
  }
  async bindConversation(user:string,id:string,external:string){
    uuid.parse(id);canonical.parse(external);
    return this.db.tx(async q=>{
      const epoch=await new LettaMappings(this.db).epochInTransaction(q,user);
      const [old]=await q.query<TeachingConversationMapping>('SELECT * FROM study_teaching_conversations WHERE id=$1 AND user_id=$2 AND epoch=$3 AND active',[id,user,epoch]);
      if(!old)throw missing();await requireVisibleSet(q,user,old.study_set_id);
      if(old.external_conversation_id!==null&&old.external_conversation_id!==external)throw conflict();
      if((await q.query('SELECT id FROM study_letta_conversations WHERE runtime_id=$1 AND external_conversation_id=$2',[old.runtime_id,external])).length)throw conflict();
      return(await q.query<TeachingConversationMapping>("UPDATE study_teaching_conversations SET external_conversation_id=$2,status='ready',updated_at=now() WHERE id=$1 RETURNING *",[id,external]))[0]!;
    },lock);
  }
  async intent(claim:ClaimedGeneration,conversationId:string){
    uuid.parse(conversationId);
    return this.db.tx(async q=>{
      const turn=await this.frozenInTransaction(q,claim);
      const [c]=await q.query<TeachingConversationMapping>("SELECT * FROM study_teaching_conversations WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND epoch=$4 AND agent_binding_id=$5 AND lesson_session_id=$6 AND active AND status='ready'",[conversationId,claim.userId,claim.studySetId,turn.epoch,turn.agent_binding_id,turn.session_id]);
      if(!c)throw conflict();
      await assertCurrentTeachingInTransaction(q,claim,null,this.now());
      const digest=hash({snapshot:claim.snapshot,provider:claim.providerConfig,conversation:conversationId,epoch:turn.epoch});
      const [old]=await q.query<TeachingSubmissionMapping>('SELECT * FROM study_letta_submissions WHERE attempt_id=$1',[claim.attemptId]);
      if(old){if(old.execution_kind!=='teaching'||old.request_sha256!==digest)throw conflict();return{submission:old,replayed:true}}
      const [submission]=await q.query<TeachingSubmissionMapping>(`INSERT INTO study_letta_submissions(user_id,epoch,runtime_id,teaching_conversation_id,study_set_id,job_id,attempt_id,request_sha256,teaching_context_sha256,execution_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'teaching') RETURNING *`,[claim.userId,turn.epoch,c.runtime_id,c.id,claim.studySetId,claim.jobId,claim.attemptId,digest,turn.context_sha256]);
      return{submission:submission!,replayed:false};
    },lock);
  }
}

/** Compare source truth, not the async projection revision. All callers retain
 * their own session/epoch/ownership gates. Legacy frozen turns have no KS003 data. */
export async function assertKnowledgeContextCurrent(q:Queryable,context:TeachingSnapshot):Promise<void>{
  if(!context.knowledgeContext)return;
  const current=await readKnowledgeGuidance(q,context.scope.userId,context.scope.learnerId,{currentQuestionId:context.scope.questionId});
  if(current.ruleVersion!==context.knowledgeContext.ruleVersion||current.sourceDigest!==context.knowledgeContext.sourceDigest)throw conflict();
  if(context.evidence.currentQuestionExposure){
    const live=await readTeachingQuestionExposure(q,context.scope.userId,context.scope.learnerId,context.scope.sessionId,context.scope.questionId);
    if(live.questionSeen!==context.evidence.currentQuestionExposure.questionSeen||live.graphSeen!==context.evidence.currentQuestionExposure.graphSeen)throw conflict();
  }
}

/** Shared pre-send/tool/gateway fence. It permits intent, never requires a grant
 * before activation, and never treats a stopped model as fresh permission. */
export async function assertCurrentTeachingInTransaction(q:Queryable,claim:ClaimedGeneration,submissionId:string|null,now:Date):Promise<TeachingTurnMapping>{
  const context=validateTeachingSnapshot(claim.snapshot.teaching);
  if(claim.snapshot.schemaVersion!==4||claim.snapshot.sources.length||claim.snapshot.promptVersion!=='lesson-turn-v1'||claim.providerConfig.provider!=='bailian'||claim.providerConfig.execution!=='letta'||claim.providerConfig.protocolVersion!=='letta-teaching-v1')throw conflict();
  await requireVisibleSet(q,claim.userId,claim.studySetId);
  const [turn]=await q.query<TeachingTurnMapping>(`SELECT t.* FROM study_lesson_agent_turns t JOIN study_generation_jobs j ON j.id=t.job_id JOIN study_generation_attempts a ON a.job_id=j.id
    JOIN study_memory_epochs e ON e.user_id=t.user_id AND e.epoch=t.epoch JOIN study_lesson_sessions l ON l.id=t.session_id JOIN study_learners k ON k.id=t.learner_id AND k.user_id=t.user_id
    JOIN study_teaching_agent_bindings b ON b.id=t.agent_binding_id JOIN study_letta_runtimes r ON r.id=b.runtime_id
    WHERE t.job_id=$1 AND t.user_id=$2 AND t.study_set_id=$3 AND a.id=$4 AND a.user_id=t.user_id AND a.lease_token=$5
    AND a.status='running' AND a.lease_expires_at>$6 AND a.lease_expires_at>clock_timestamp() AND j.status='running' AND j.current_attempt_id=a.id
    AND j.input_snapshot=$7::jsonb AND j.provider_config=$8::jsonb AND t.context_sha256=$9 AND t.context_snapshot=$10::jsonb
    AND e.state='active' AND t.disposition='active' AND l.user_id=t.user_id AND l.status='active' AND l.version=t.session_version AND l.step_index=t.step_index AND l.mainline->>l.step_index=t.question_id AND k.version=t.learner_card_version
    AND b.user_id=t.user_id AND b.learner_id=t.learner_id AND b.epoch=t.epoch AND b.status='ready' AND b.external_agent_id IS NOT NULL AND r.status='ready' AND r.external_agent_id IS DISTINCT FROM b.external_agent_id`,[claim.jobId,claim.userId,claim.studySetId,claim.attemptId,claim.leaseToken,now.toISOString(),JSON.stringify(claim.snapshot),JSON.stringify(claim.providerConfig),context.snapshotSha256,JSON.stringify(context)]);
  if(!turn)throw conflict();
  await assertKnowledgeContextCurrent(q,context);
  if(submissionId){
    const [s]=await q.query(`SELECT s.id FROM study_letta_submissions s JOIN study_teaching_conversations c ON c.id=s.teaching_conversation_id
      WHERE s.id=$1 AND s.user_id=$2 AND s.job_id=$3 AND s.attempt_id=$4 AND s.execution_kind='teaching' AND s.status IN('intent','accepted','running') AND s.teaching_context_sha256=$5
      AND c.agent_binding_id=$6 AND c.lesson_session_id=$7 AND c.epoch=$8 AND c.active AND c.status='ready' AND c.external_conversation_id IS NOT NULL`,[submissionId,claim.userId,claim.jobId,claim.attemptId,turn.context_sha256,turn.agent_binding_id,turn.session_id,turn.epoch]);
    if(!s)throw conflict();
  }
  return turn;
}
