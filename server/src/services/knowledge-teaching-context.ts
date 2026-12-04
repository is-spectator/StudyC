import type { Queryable } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { classifyKnowledgeEvidence } from "../teaching/knowledge-evidence.js";
import { buildKnowledgeGuidance, type KnowledgeGuidance } from "../teaching/knowledge-guidance.js";
import { SEGMENT_QUESTION_EVIDENCE, type SegmentKnowledgeId } from "../teaching/knowledge-objectives.js";
import { aggregateKnowledgeEvidence, KNOWLEDGE_STATE_POLICY_VERSION } from "../teaching/knowledge-state.js";
import { courseContentHash, reviewedSegmentCourse, studentStep, validateReviewedCourse, type ReviewedCourseTemplate } from "../teaching/segment-course-template.js";
import { createSegmentLessonPack, type QID } from "../teaching/segment-lesson-pack.js";
import { createAdaptiveSegmentPack, type AdaptivePlan } from "../teaching/adaptive-segment-course.js";
import { requireActiveUser } from "./identity.js";
import { KNOWLEDGE_EVIDENCE_ADAPTER_VERSION, readKnowledgeEvidence } from "./knowledge-evidence-source.js";

type ExposureEvent = {session_id:string;step_index:number;question_id:string|null;question_fingerprint:string;graph_fingerprint:string|null;exposure_level:string|null;kind:string;data:{adultHelp?:string;draft?:{adultHelp?:string}|null}};
type ExposureSession = {
  id:string;mainline:QID[];context_question_id:"I01"|"I02";content_snapshot:ReviewedCourseTemplate;content_sha256:string;
  pack_snapshot:ReturnType<typeof createSegmentLessonPack>;pack_sha256:string;
  adaptation_snapshot:AdaptivePlan|null;adaptation_sha256:string|null;version_content:ReviewedCourseTemplate;version_sha256:string;
};

/** G05 has no geometry identity. Its reviewed short wording must not turn the
 * same printed sum into a fresh task. Link the event to the immutable owned
 * course and frozen question; a bare event question_id is not sufficient. */
async function registeredNoGraphExposure(q:Queryable,user:string,learner:string,events:ExposureEvent[]):Promise<boolean> {
  const relevant=events.filter(event=>event.question_id==="G05"&&event.graph_fingerprint===null);
  if(!relevant.length)return false;
  const sessions=await q.query<ExposureSession>(`SELECT s.id,s.mainline,s.context_question_id,s.content_snapshot,s.content_sha256,s.pack_snapshot,s.pack_sha256,s.adaptation_snapshot,s.adaptation_sha256,
    v.content_snapshot AS version_content,v.content_sha256 AS version_sha256 FROM study_lesson_sessions s
    JOIN study_courses c ON c.id=s.course_id AND c.user_id=s.user_id AND c.study_set_id=s.study_set_id AND c.learner_id=s.learner_id AND c.learner_card_version=s.learner_card_version
    JOIN study_course_versions v ON v.course_id=s.course_id AND v.version=s.course_version AND v.user_id=s.user_id AND v.study_set_id=s.study_set_id
    WHERE s.user_id=$1 AND s.learner_id=$2 AND s.id=ANY($3::uuid[])`,[user,learner,[...new Set(relevant.map(event=>event.session_id))]]);
  return sessions.some(session=>{
    try {
      if(courseContentHash(session.content_snapshot)!==session.content_sha256 || courseContentHash(session.pack_snapshot)!==session.pack_sha256
        || courseContentHash(session.version_content)!==session.version_sha256) return false;
      validateReviewedCourse(session.content_snapshot);validateReviewedCourse(session.version_content);
      const plan=session.adaptation_snapshot;
      if(plan ? courseContentHash(plan)!==session.adaptation_sha256 || courseContentHash(plan)!==courseContentHash(session.content_snapshot.adaptivePlan)
        || courseContentHash(plan.selectedSteps)!==courseContentHash(session.mainline) || plan.contextQuestionId!==session.context_question_id
        : session.content_sha256!==session.version_sha256) return false;
      const expectedPack=plan?createAdaptiveSegmentPack(plan.teachingVariant,session.context_question_id):createSegmentLessonPack(session.context_question_id);
      if(courseContentHash(session.pack_snapshot)!==courseContentHash(expectedPack))return false;
      const step=studentStep(session.content_snapshot,"G05")!,versionStep=studentStep(session.version_content,"G05")!;
      if(step.graph!==null||step.usesPreviousGraph||versionStep.graph!==null||versionStep.usesPreviousGraph)return false;
      const fingerprint=courseContentHash({prompt:step.prompt,responseKind:expectedPack.G05.responseKind,graphHash:null});
      return relevant.some(event=>event.session_id===session.id&&session.mainline[event.step_index]==="G05"&&event.question_fingerprint===fingerprint);
    } catch { return false; }
  });
}

/** A transaction-local read, never a nested projection rebuild. The digest covers
 * math evidence and actual question/help exposure, not bookkeeping decisions.
 * Scheduling a practice must not immediately invalidate its own recommendation. */
export async function readKnowledgeGuidance(q: Queryable, user: string, learner: string,
  options: { currentQuestionId?: QID; now?: Date } = {}): Promise<KnowledgeGuidance> {
  await requireActiveUser(q, user);
  const [owner] = await q.query("SELECT id FROM study_learner_identities WHERE user_id=$1 AND id=$2", [user, learner]);
  if (!owner) throw new GenerationError("not_found", "没有找到孩子的学习记录。");
  const source = await readKnowledgeEvidence(q, user, learner);
  const rows = await q.query<ExposureEvent>(`SELECT e.session_id,e.step_index,e.question_id,e.question_fingerprint,e.graph_fingerprint,e.exposure_level,e.kind,e.data
    FROM study_lesson_events e JOIN study_lesson_sessions s ON s.id=e.session_id AND s.user_id=e.user_id AND s.learner_id=e.learner_id AND s.study_set_id=e.study_set_id
    WHERE e.user_id=$1 AND e.learner_id=$2 AND (e.exposure_level IS NOT NULL OR e.kind IN('answer_submitted','adult_help_reported','paused','step_skipped'))`, [user, learner]);
  const exposureFacts = new Set<string>();
  const seenGraphs = new Set<string>(), seenQuestions = new Set<string>();
  const exposed:ExposureEvent[]=[];
  for (const row of rows) {
    const adult = row.data.adultHelp ?? row.data.draft?.adultHelp;
    const level = row.exposure_level ?? (adult === "answer" ? "E" : adult === "math_hint" ? "P" : adult === "unknown" ? "unknown" : null);
    if (!level && row.kind !== "answer_submitted") continue;
    exposed.push(row);
    exposureFacts.add(JSON.stringify([row.question_fingerprint,row.graph_fingerprint,level ?? "seen"]));
    seenQuestions.add(row.question_fingerprint);
    if (row.graph_fingerprint) seenGraphs.add(row.graph_fingerprint);
  }
  const sumSeen=await registeredNoGraphExposure(q,user,learner,exposed);
  if(sumSeen)exposureFacts.add("registered-question:segment-counting-v1:G05");
  const course = reviewedSegmentCourse(), exposure = {} as Record<QID,"seen"|"unseen">;
  for (const id of Object.keys(SEGMENT_QUESTION_EVIDENCE) as QID[]) {
    const step = studentStep(course,id)!;
    const graph = step.usesPreviousGraph ? studentStep(course,"I01")!.graph : step.graph;
    const graphHash = graph ? courseContentHash({orientation:graph.orientation,offsets:graph.positions.map(p=>p.offset)}) : null;
    const questionHash = courseContentHash({prompt:step.prompt,responseKind:SEGMENT_QUESTION_EVIDENCE[id].responseKind,graphHash});
    exposure[id] = id==="G05"&&sumSeen || seenQuestions.has(questionHash) || graphHash !== null && seenGraphs.has(graphHash) ? "seen" : "unseen";
  }
  const lastCoreObservationAt: Partial<Record<SegmentKnowledgeId,string>> = {};
  for (const evidence of source.evidence) {
    if (SEGMENT_QUESTION_EVIDENCE[evidence.source.questionId].checks[evidence.check]?.use !== "scored" || !classifyKnowledgeEvidence(evidence).observed) continue;
    const old = lastCoreObservationAt[evidence.knowledgeId];
    if (!old || Date.parse(evidence.source.submittedAt) > Date.parse(old)) lastCoreObservationAt[evidence.knowledgeId] = evidence.source.submittedAt;
  }
  const sourceDigest = courseContentHash({user,learner,adapter:KNOWLEDGE_EVIDENCE_ADAPTER_VERSION,statePolicy:KNOWLEDGE_STATE_POLICY_VERSION,
    evidence:source.evidence,excludedAttempts:source.excludedAttempts,exposure:[...exposureFacts].sort()});
  return buildKnowledgeGuidance({entries:aggregateKnowledgeEvidence(source.evidence),sourceDigest,exposure,lastCoreObservationAt,
    now:(options.now ?? new Date()).toISOString(),...(options.currentQuestionId ? {currentQuestionId:options.currentQuestionId} : {})});
}
