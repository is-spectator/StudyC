import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Queryable, Transaction } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { knowledgeGuidanceSchema, knowledgePracticeCandidateSchema, type KnowledgeGuidance, type KnowledgePracticeCandidate } from "../teaching/knowledge-guidance.js";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { requireActiveUser } from "./identity.js";
import { readKnowledgeGuidance } from "./knowledge-teaching-context.js";
import { LessonSessionService } from "./lesson-sessions.js";
import { requireVisibleSet } from "./set-visibility.js";

const uuid=z.uuid(), digest=z.string().regex(/^[a-f0-9]{64}$/);
const availability=z.enum(["present","start_only","none"]);
const startInput=z.object({clientRequestId:uuid,sourceDigest:digest,candidateId:z.string().min(1).max(160),adultAvailability:availability.optional()}).strict();
const savedInput=z.object({clientRequestId:uuid,adultAvailability:availability.optional()}).strict();
const missing=()=>new GenerationError("not_found","没有找到这项练习安排。");
const stale=()=>new GenerationError("version_conflict","孩子的学习记录已有变化，请刷新后按最新安排继续。");
type Row={id:string;user_id:string;study_set_id:string;learner_id:string;course_id:string;source_session_id:string|null;source:"agent"|"learning_state";source_key:string;source_digest:string;guidance:KnowledgeGuidance;guidance_sha256:string;candidate:KnowledgePracticeCandidate;candidate_sha256:string;session_id:string|null;created_at:Date|string;session_status?:string|null};
export interface KnowledgePracticeView {
  id:string;studySetId:string;sessionId:string|null;status:"planned"|"started"|"completed"|"superseded";
  candidate:KnowledgePracticeCandidate;createdAt:string;source:"agent"|"learning_state";
}
function verified(row:Row){
  if(courseContentHash(row.guidance)!==row.guidance_sha256||courseContentHash(row.candidate)!==row.candidate_sha256)throw new GenerationError("service_unavailable","练习安排需要重新核对。");
  const guidance=knowledgeGuidanceSchema.parse(row.guidance),candidate=knowledgePracticeCandidateSchema.parse(row.candidate);
  if(guidance.sourceDigest!==row.source_digest||!guidance.candidates.some(c=>courseContentHash(c)===courseContentHash(candidate)))throw new GenerationError("service_unavailable","练习依据需要重新核对。");
  return candidate;
}
function view(row:Row,currentDigest:string|null):KnowledgePracticeView {
  return{id:row.id,studySetId:row.study_set_id,sessionId:row.session_id,
    status:row.session_id?row.session_status==="completed"?"completed":"started":row.source_digest===currentDigest?"planned":"superseded",
    candidate:verified(row),createdAt:new Date(row.created_at).toISOString(),source:row.source};
}
async function owned(q:Queryable,user:string,id:string){
  const [row]=await q.query<Row>(`SELECT p.*,s.status AS session_status FROM study_knowledge_practices p LEFT JOIN study_lesson_sessions s ON s.id=p.session_id AND s.user_id=p.user_id
    WHERE p.user_id=$1 AND p.id=$2`,[user,id]);
  if(!row)throw missing();await requireVisibleSet(q,user,row.study_set_id);verified(row);return row;
}

/** Called only after validating the server-frozen Agent action; no client prose,
 * arbitrary question order, status writes or implicit course confirmation. */
export async function scheduleKnowledgePracticeInTransaction(q:Transaction,input:{user:string;learner:string;studySetId:string;courseId:string;sourceSessionId:string|null;sourceKey:string;source:"agent"|"learning_state";guidance:KnowledgeGuidance;candidateId:string}) {
  const guidance=knowledgeGuidanceSchema.parse(input.guidance),candidate=guidance.candidates.find(c=>c.id===input.candidateId);
  if(!candidate)throw new GenerationError("invalid_input","这项练习不在当前推荐中。");
  await requireVisibleSet(q,input.user,input.studySetId);
  const [course]=await q.query("SELECT id FROM study_courses WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND learner_id=$4 AND status='confirmed' AND purpose='formal'",[input.courseId,input.user,input.studySetId,input.learner]);
  if(!course)throw missing();
  const [old]=await q.query<Row>("SELECT * FROM study_knowledge_practices WHERE user_id=$1 AND source_key=$2",[input.user,input.sourceKey]);
  if(old){if(old.source_digest!==guidance.sourceDigest||old.candidate_sha256!==courseContentHash(candidate))throw stale();return old.id;}
  const id=randomUUID();
  await q.query(`INSERT INTO study_knowledge_practices(id,user_id,study_set_id,learner_id,course_id,source_session_id,source,source_key,source_digest,guidance,guidance_sha256,candidate,candidate_sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[id,input.user,input.studySetId,input.learner,input.courseId,input.sourceSessionId,input.source,input.sourceKey,guidance.sourceDigest,JSON.stringify(guidance),courseContentHash(guidance),JSON.stringify(candidate),courseContentHash(candidate)]);
  return id;
}

export class KnowledgePracticeService {
  constructor(private readonly db:Db,private readonly now=()=>new Date()){}
  private async learner(q:Queryable,user:string){
    await requireActiveUser(q,user);
    const [learner]=await q.query<{id:string;fields:{readingSupport:string|null}}>("SELECT id,fields FROM study_learners WHERE user_id=$1 AND confirmed",[user]);
    return learner??null;
  }
  private async course(q:Queryable,user:string,learner:string){
    const [course]=await q.query<{id:string;study_set_id:string}>(`SELECT c.id,c.study_set_id FROM study_courses c
      JOIN study_sets s ON s.id=c.study_set_id AND s.user_id=c.user_id
      LEFT JOIN study_set_lifecycle l ON l.study_set_id=c.study_set_id AND l.user_id=c.user_id
      WHERE c.user_id=$1 AND c.learner_id=$2 AND c.status='confirmed' AND c.purpose='formal' AND l.deleted_at IS NULL
      ORDER BY c.created_at DESC,c.id DESC LIMIT 1`,[user,learner]);
    return course??null;
  }
  async list(user:string){
    return this.db.tx(async q=>{
      const learner=await this.learner(q,user);
      if(!learner)return{availability:"needs_profile" as const,sourceDigest:null,reason:"先填写孩子的基本信息和读题方式，再开始适合他的短练习。",adultRequired:true,recommendations:[],items:[]};
      const guidance=await readKnowledgeGuidance(q,user,learner.id,{now:this.now()}),course=await this.course(q,user,learner.id);
      const rows=await q.query<Row>(`SELECT p.*,s.status AS session_status FROM study_knowledge_practices p
        LEFT JOIN study_lesson_sessions s ON s.id=p.session_id AND s.user_id=p.user_id
        LEFT JOIN study_set_lifecycle l ON l.study_set_id=p.study_set_id AND l.user_id=p.user_id
        WHERE p.user_id=$1 AND p.learner_id=$2 AND l.deleted_at IS NULL ORDER BY CASE WHEN s.status IN ('active','paused') THEN 0 ELSE 1 END,p.created_at DESC,p.id DESC LIMIT 20`,[user,learner.id]);
      return{availability:course?"ready" as const:"needs_course" as const,sourceDigest:guidance.sourceDigest,
        reason:course?guidance.reason:"先从学习集的线段样板课开始，完成课程确认后，这里会接着安排短练习。",
        adultRequired:learner.fields.readingSupport!=="self_read",recommendations:course?guidance.candidates:[],items:rows.map(row=>view(row,guidance.sourceDigest))};
    },`studyc:lessons:${user}`);
  }
  async start(user:string,raw:unknown,practiceId?:string){
    const input=practiceId?savedInput.parse(raw):startInput.parse(raw);if(practiceId)uuid.parse(practiceId);
    const hash=courseContentHash({practiceId:practiceId??null,input});
    return this.db.tx(async q=>{
      const learner=await this.learner(q,user);if(!learner)throw new GenerationError("job_conflict","请先保存孩子的基本信息。");
      const lessons=new LessonSessionService(this.db);
      const [command]=await q.query<{practice_id:string;request_digest:string}>("SELECT practice_id,request_digest FROM study_knowledge_practice_commands WHERE user_id=$1 AND client_request_id=$2",[user,input.clientRequestId]);
      if(command){
        if(command.request_digest!==hash)throw new GenerationError("idempotency_conflict","同一次开课请求的内容发生变化，请先核对原请求。");
        const old=await owned(q,user,command.practice_id);if(!old.session_id)throw missing();
        return{practice:view(old,old.source_digest),session:await lessons.getInTransaction(q,user,old.study_set_id,old.session_id),replayed:true};
      }
      const guidance=await readKnowledgeGuidance(q,user,learner.id,{now:this.now()});
      let id=practiceId;
      if(!id){
        const selected=input as z.infer<typeof startInput>;
        if(selected.sourceDigest!==guidance.sourceDigest)throw stale();
        const course=await this.course(q,user,learner.id);if(!course)throw new GenerationError("job_conflict","请先确认一份线段课程，再开始后续练习。");
        id=await scheduleKnowledgePracticeInTransaction(q,{user,learner:learner.id,studySetId:course.study_set_id,courseId:course.id,sourceSessionId:null,
          sourceKey:`request:${input.clientRequestId}`,source:"learning_state",guidance,candidateId:selected.candidateId});
      }
      let row=await owned(q,user,id);
      const previouslyStarted=!!row.session_id;
      if(!row.session_id){
        if(row.source_digest!==guidance.sourceDigest)throw stale();
        const candidate=verified(row);
        if(candidate.notBefore&&Date.parse(candidate.notBefore)>this.now().getTime())throw new GenerationError("job_conflict","这次复查还没到时间，可以先休息或选择当前练习。");
        if(learner.fields.readingSupport!=="self_read"&&input.adultAvailability!=="present")throw new GenerationError("job_conflict","这节课需要成人逐字读题，请确认成人在场再开始。");
        const session=await lessons.startKnowledgePracticeInTransaction(q,user,id,input.adultAvailability??"none");
        await q.query("UPDATE study_knowledge_practices SET session_id=$3 WHERE user_id=$1 AND id=$2 AND session_id IS NULL",[user,id,session.id]);
        row=await owned(q,user,id);
      }
      await q.query("INSERT INTO study_knowledge_practice_commands(user_id,client_request_id,practice_id,study_set_id,learner_id,request_digest) VALUES($1,$2,$3,$4,$5,$6)",[user,input.clientRequestId,id,row.study_set_id,row.learner_id,hash]);
      return{practice:view(row,guidance.sourceDigest),session:await lessons.getInTransaction(q,user,row.study_set_id,row.session_id!),replayed:previouslyStarted};
    },`studyc:lessons:${user}`);
  }
}
