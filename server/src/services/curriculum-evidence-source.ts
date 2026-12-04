import type { Queryable } from '../db/db.js';
import { buildCoursePlan, gradeStepAnswer, parseStepAnswer, type CourseId, type CoursePlan } from '../curriculum/index.js';
import { courseContentHash } from '../teaching/segment-course-template.js';
import { CURRICULUM_EVIDENCE_ADAPTER_VERSION, CURRICULUM_KNOWLEDGE_IDS, CURRICULUM_KNOWLEDGE_STANDARD_VERSION, curriculumTaskDefinition, curriculumTemplateId, curriculumInstructionExposes, type CurriculumTaskDefinition } from '../teaching/curriculum-knowledge.js';
import type { KnowledgeHistoryTask } from '../teaching/knowledge-state.js';

type Session={id:string;user_id:string;learner_id:string;course_id:string;course_version:number;step_ids:string[];content_snapshot:CoursePlan;content_sha256:string;preferences:{presentationPreference:'show_first'|'try_first';density:'compact'|'one_action'}};
type Attempt={id:string;user_id:string;session_id:string;step_index:number;step_id:string;number:number;response:Record<string,unknown>;grade:unknown;help_level:'I'|'P'|'E'|'unknown';created_at:Date|string};
type Event={id:string;user_id:string;session_id:string;sequence:number;step_index:number;step_id:string;kind:string;data:Record<string,unknown>;created_at:Date|string};
type Delivery={id:string;user_id:string;session_id:string;step_index:number;step_id:string;help_id:string;level:'P'|'E';text:string;source:'reviewed_course'|'model';external_turn_id:string|null;created_at:Date|string};
type MaterialSource={id:string;session_id:string;learner_id:string;template_id:CourseId;source_sha256:string;body:string;rule_version:string;association_rule:string;links:unknown;links_sha256:string};
type Verified={session:Session;template:CourseId;tasks:Map<string,CurriculumTaskDefinition>;source:'market'|'material'};
const iso=(value:Date|string)=>new Date(value).toISOString();
const same=(a:unknown,b:unknown)=>courseContentHash(a)===courseContentHash(b);
const adultTypes=new Set(['none','access_only','math_hint','answer','unknown']);
function adultDeclaration(event:Event){
 if(event.kind==='answer_submitted'&&event.data.evidenceVersion!==CURRICULUM_KNOWLEDGE_STANDARD_VERSION)return'unknown';
 return typeof event.data.adultHelp==='string'&&adultTypes.has(event.data.adultHelp)?event.data.adultHelp:'unknown';
}

/** The immutable answer remains the authority. We regrade its owned, registered
 * plan and reconstruct help at the answer's time rather than trust old grades. */
export async function readCurriculumEvidence(q:Queryable,user:string,learner:string){
 const [owner]=await q.query('SELECT id FROM study_learner_identities WHERE id=$1 AND user_id=$2',[learner,user]);
 const histories=Object.fromEntries(CURRICULUM_KNOWLEDGE_IDS.map(id=>[id,[] as KnowledgeHistoryTask[]]));
 const evidence:Record<string,unknown>[]=[];
 if(!owner)return{histories,evidence,excludedAttempts:0,sourceDigest:courseContentHash({adapter:CURRICULUM_EVIDENCE_ADAPTER_VERSION,user,learner,evidence})};
 const sessions=await q.query<Session>('SELECT * FROM study_classroom_sessions WHERE user_id=$1 AND learner_id=$2 ORDER BY created_at,id',[user,learner]);
 const attempts=await q.query<Attempt>(`SELECT a.* FROM study_classroom_attempts a JOIN study_classroom_sessions s ON s.id=a.session_id AND s.user_id=a.user_id WHERE a.user_id=$1 AND s.learner_id=$2 ORDER BY a.created_at,a.id`,[user,learner]);
 const events=await q.query<Event>(`SELECT e.* FROM study_classroom_events e JOIN study_classroom_sessions s ON s.id=e.session_id AND s.user_id=e.user_id WHERE e.user_id=$1 AND s.learner_id=$2 ORDER BY e.created_at,e.session_id,e.sequence`,[user,learner]);
 const deliveries=await q.query<Delivery>(`SELECT d.* FROM study_classroom_deliveries d JOIN study_classroom_sessions s ON s.id=d.session_id AND s.user_id=d.user_id WHERE d.user_id=$1 AND s.learner_id=$2 ORDER BY d.created_at,d.id`,[user,learner]);
 const materials=sessions.some(s=>s.course_id.startsWith('material-'))?await q.query<MaterialSource>(`SELECT m.id,m.session_id,m.learner_id,m.template_id,m.source_sha256,m.rule_version,v.body,k.rule_version AS association_rule,k.links,k.links_sha256
  FROM study_material_classrooms m JOIN study_material_versions v ON v.material_id=m.material_id AND v.version=m.material_version AND v.user_id=m.user_id AND v.study_set_id=m.study_set_id
  JOIN study_material_knowledge k ON k.id=m.association_id AND k.user_id=m.user_id AND k.study_set_id=m.study_set_id AND k.material_id=m.material_id AND k.material_version=m.material_version AND k.source_sha256=m.source_sha256
  WHERE m.user_id=$1 AND m.learner_id=$2`,[user,learner]):[];
 const verified=new Map<string,Verified>(),invalidSessions=new Set<string>();
 for(const session of sessions){
  try{
   const plan=session.content_snapshot,template=curriculumTemplateId(plan);
   if(!template||session.user_id!==user||session.learner_id!==learner||session.course_id!==plan.courseId||session.course_version!==plan.courseVersion||courseContentHash(plan)!==session.content_sha256
    ||!same(session.step_ids,plan.steps.map(s=>s.id))||session.preferences.presentationPreference!==plan.presentationPreference||session.preferences.density!==plan.density)throw Error('invalid_curriculum_snapshot');
   if(session.course_id.startsWith('material-')){
    const source=materials.find(m=>m.session_id===session.id&&'material-'+m.id===session.course_id);
    if(!source||source.learner_id!==learner||source.template_id!==template||courseContentHash(source.body)!==source.source_sha256||courseContentHash(source.links)!==source.links_sha256||source.rule_version!==plan.materialOrigin?.ruleVersion||source.association_rule!==source.rule_version)throw Error('unlinked_material_course');
    const {validateMaterialCoursePlan,analyzeMaterialKnowledge}=await import('../curriculum/material-course.js');
    if(!same(source.links,analyzeMaterialKnowledge(source.body))||!validateMaterialCoursePlan(plan,source.body,source.template_id))throw Error('invalid_material_course');
   }else if(plan.materialOrigin||!same(plan,buildCoursePlan(template,{presentationPreference:plan.presentationPreference,density:plan.density})))throw Error('unregistered_market_plan');
   const tasks=new Map<string,CurriculumTaskDefinition>();for(const step of plan.steps){const task=curriculumTaskDefinition(plan,template,step.id);if(task)tasks.set(step.id,task);}
   verified.set(session.id,{session,template,tasks,source:session.course_id.startsWith('material-')?'material':'market'});
  }catch{invalidSessions.add(session.id);}
 }
 function eventTask(event:Event):CurriculumTaskDefinition|null{
  const source=verified.get(event.session_id);if(!source||source.session.step_ids[event.step_index]!==event.step_id)return null;
  const step=source.session.content_snapshot.steps.find(s=>s.id===event.step_id)!;
  return source.tasks.get(step.teachesStepId??event.step_id)??null;
 }
 let excludedAttempts=0;
 for(const attempt of attempts){
  try{
   const source=verified.get(attempt.session_id),task=source?.tasks.get(attempt.step_id),plan=source?.session.content_snapshot;
   if(!source||!task||!plan||attempt.user_id!==user||source.session.step_ids[attempt.step_index]!==attempt.step_id||!Number.isInteger(attempt.number)||attempt.number<1)throw Error('unverified_curriculum_attempt');
   const submitted=events.filter(e=>e.session_id===attempt.session_id&&e.kind==='answer_submitted'&&e.data.attemptId===attempt.id);
   if(submitted.length!==1)throw Error('missing_curriculum_submission');const event=submitted[0]!;
   if(event.step_index!==attempt.step_index||event.step_id!==attempt.step_id||event.data.number!==attempt.number||event.data.first!==(attempt.number===1)||iso(event.created_at)!==iso(attempt.created_at))throw Error('mismatched_curriculum_submission');
   const before=(e:Event)=>e.session_id===event.session_id?e.sequence<event.sequence:Date.parse(iso(e.created_at))<=Date.parse(iso(attempt.created_at));
   const present=events.filter(e=>e.session_id===event.session_id&&e.step_index===event.step_index&&e.kind==='step_presented'&&e.sequence<event.sequence);
   if(present.length!==1||present[0]!.step_id!==attempt.step_id)throw Error('missing_curriculum_presentation');
   const parsed=parseStepAnswer(plan,attempt.step_id,attempt.response),grade=gradeStepAnswer(plan,attempt.step_id,parsed);
   if(grade.status==='invalid')throw Error('invalid_curriculum_answer');
   const prior=events.filter(e=>{
    if(!before(e))return false;
    if(eventTask(e)?.questionFingerprint===task.questionFingerprint)return true;
    const previous=verified.get(e.session_id);
    return !!previous&&previous.session.step_ids[e.step_index]===e.step_id&&['help_issued','help_acknowledged'].includes(e.kind)
     &&curriculumInstructionExposes(previous.session.content_snapshot,e.step_id,plan,attempt.step_id,e.session_id===event.session_id);
   });
   const seen=prior.some(e=>e.kind==='step_presented'&&e.id!==present[0]!.id);
   const adult=adultDeclaration(event);
   // A later neutral declaration cannot undo help recorded on an earlier answer
   // or pause, including another owned course presenting the same mathematics.
   const adultFacts=[adult,...prior.filter(e=>e.kind==='adult_help_reported'||e.kind==='answer_submitted').map(adultDeclaration)];
   let acknowledged:'I'|'P'|'E'='I',pending=false,unreliableHelp=false;
   for(const issued of prior.filter(e=>e.kind==='help_issued')){
    const delivery=deliveries.find(d=>d.id===issued.data.deliveryId&&d.user_id===user&&d.session_id===issued.session_id&&d.step_index===issued.step_index&&d.step_id===issued.step_id);
    if(!delivery||delivery.level!==issued.data.level||delivery.text!==issued.data.text||iso(delivery.created_at)!==iso(issued.created_at)){unreliableHelp=true;continue;}
    const issuedSource=verified.get(issued.session_id)!,definition=issuedSource.session.content_snapshot.steps.find(s=>s.id===issued.step_id)!;
    if(delivery.source==='reviewed_course'){
     const expected=definition.phase==='instruction'?{id:definition.id+':instruction',level:'E',text:(issuedSource.session.content_snapshot.density==='compact'?[definition.text.join('\n\n')]:definition.text).join('\n')}:definition.help?.[delivery.level];
     if(!expected||expected.id!==delivery.help_id||expected.level!==delivery.level||expected.text!==delivery.text){unreliableHelp=true;continue;}
    }else if(delivery.source!=='model'||!delivery.external_turn_id||delivery.level!=='E'){unreliableHelp=true;continue;}
    const ack=events.find(e=>e.session_id===issued.session_id&&e.step_index===issued.step_index&&e.kind==='help_acknowledged'&&e.data.deliveryId===delivery.id&&e.data.level===delivery.level&&e.sequence>issued.sequence&&before(e));
    if(!ack)pending=true;else if(delivery.level==='E'||acknowledged==='I')acknowledged=delivery.level;
   }
   // A missing old adult declaration is unknown, not a retroactive "none".
   // Stored help is only a conservative lower bound, never the grading source.
   const help=acknowledged==='E'||adultFacts.includes('answer')||attempt.help_level==='E'?'E':acknowledged==='P'||adultFacts.includes('math_hint')||attempt.help_level==='P'||task.intrinsicHelp==='P'?'P':pending||unreliableHelp||adultFacts.includes('unknown')||attempt.help_level==='unknown'?'unknown':'I';
   const reasons:string[]=[];if(help==='E')reasons.push('answer_exposed');if(help==='P')reasons.push('math_hint');if(help==='unknown')reasons.push('help_unknown');if(seen)reasons.push('prior_exposure');if(attempt.number>1)reasons.push('repeated_attempt');
   const observed=grade.status==='correct'||grade.status==='incorrect',independent=observed&&help==='I'&&!seen&&attempt.number===1;
   const outcome=grade.status==='correct'?'correct' as const:grade.status==='incorrect'?'incorrect' as const:'unobserved' as const;
   const history:KnowledgeHistoryTask={attemptId:attempt.id,sessionId:attempt.session_id,submittedAt:iso(attempt.created_at),graphFingerprint:null,variationFingerprint:task.variationFingerprint,
    expectedScoredCriteria:[task.criterionId],observations:[{criterionId:task.criterionId,use:'scored',outcome,observed,independent}],exclusionReasons:reasons};
   histories[task.knowledgeId]!.push(history);
   evidence.push({schemaVersion:1,standardVersion:CURRICULUM_KNOWLEDGE_STANDARD_VERSION,adapterVersion:CURRICULUM_EVIDENCE_ADAPTER_VERSION,userId:user,learnerId:learner,knowledgeId:task.knowledgeId,criterionId:task.criterionId,
    source:{kind:source.source==='material'?'material_classroom_attempt':'market_classroom_attempt',attemptId:attempt.id,attemptNumber:attempt.number,sessionId:attempt.session_id,courseId:source.session.course_id,courseVersion:source.session.course_version,stepId:attempt.step_id,contentSha256:source.session.content_sha256,submittedAt:history.submittedAt},
    questionFingerprint:task.questionFingerprint,variationFingerprint:task.variationFingerprint,grader:'course-math.v1',response:attempt.response,originalGrade:attempt.grade,grade,adultHelp:adult,helpLevel:help,priorQuestionSeen:seen,independent,history});
  }catch{excludedAttempts++;}
 }
 return{histories,evidence,excludedAttempts,sourceDigest:courseContentHash({adapter:CURRICULUM_EVIDENCE_ADAPTER_VERSION,user,learner,evidence,excludedAttempts,invalidSessions:[...invalidSessions].sort()})};
}
