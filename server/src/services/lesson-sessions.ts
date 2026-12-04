import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Queryable,Transaction } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { requireVisibleSet } from "./set-visibility.js";
import { courseContentHash, studentStep, validateReviewedCourse, type ReviewedCourseTemplate } from "../teaching/segment-course-template.js";
import { createSegmentLessonPack, type QID, type SegmentLessonHelp } from "../teaching/segment-lesson-pack.js";
import { assessLessonAnswer, lessonDraftSchema } from "../teaching/lesson-assessment.js";
import type { LessonAction, LessonAttempt, LessonChecks, LessonDelivery, LessonDraft, LessonHelpSnapshot, LessonReceipt, LessonRecord, LessonSessionSummary, LessonSessionView } from "../teaching/lesson-session-contracts.js";
import { TeachingMappings, assertKnowledgeContextCurrent } from "../letta/teaching-mappings.js";
import { knowledgePracticeCandidateSchema, type KnowledgePracticeCandidate } from "../teaching/knowledge-guidance.js";
import { TEACHING_PROTOCOL_VERSION, validateTeachingOutput, validateTeachingSnapshot } from "../teaching/agent-contracts.js";
import { CONCEPT_CLARIFICATION_PROMPT,needsConceptClarification,type AdaptivePlan,type AdaptiveChildChoice } from '../teaching/adaptive-segment-course.js';

const uuid = z.uuid().transform((v) => v.toLowerCase());
const version = z.number().int().positive().max(2147483646);
const base = z.object({ clientRequestId: uuid, expectedVersion: version, stepId: z.string().regex(/^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/) });
const availability=z.enum(['present','start_only','none']);
const childChoiceSchema=z.object({presentationPreference:z.enum(['try_first','show_first']).optional(),expressionPreference:z.enum(['point','written']).optional()}).strict().refine(v=>Object.keys(v).length>0);
const actionSchema = z.discriminatedUnion("action", [
  base.extend({ action: z.literal("submit"), answer: lessonDraftSchema }).strict(),
  base.extend({ action: z.literal("pause"), draft: lessonDraftSchema.nullable() }).strict(),
  base.extend({ action: z.literal("skip"), draft: lessonDraftSchema.nullable() }).strict(),
  ...["next", "request_help"].map((action) => base.extend({ action: z.literal(action) }).strict()),
  base.extend({action:z.literal('resume'),adultAvailability:availability.optional()}).strict(),
  base.extend({action:z.literal('clarify_concept'),answer:z.enum(['yes','no','unsure']),adultHelp:z.enum(['none','access_only','math_hint','answer','unknown'])}).strict(),
  base.extend({ action: z.literal("ack_help"), deliveryId: uuid }).strict(),
]);
const startSchema = z.object({ clientRequestId: uuid, expectedCourseVersion: version,adultAvailability:availability.optional(),childChoice:childChoiceSchema.optional() }).strict();
const mainline: QID[] = ["D01", "D02", "G02", "G03", "G04", "I01", "I03"];
type SessionRow = {
  id: string; user_id: string; study_set_id: string; course_id: string; course_version: number;
  learner_id: string; learner_card_version: number; version: number; status: "active" | "paused" | "completed";
  step_index: number; mainline: QID[]; context_question_id: "I01" | "I02";
  content_snapshot: ReviewedCourseTemplate; content_sha256: string;
  pack_snapshot: ReturnType<typeof createSegmentLessonPack>; pack_sha256: string; draft: LessonDraft | null;
  created_at: Date | string; updated_at: Date | string; completed_at: Date | string | null;
  purpose:'formal'|'diagnostic';preparation_id:string|null;path_version:1|2|3;practice_id:string|null;practice_candidate?:KnowledgePracticeCandidate|null;adaptation_snapshot:AdaptivePlan|null;adaptation_sha256:string|null;child_choice:AdaptiveChildChoice|null;adult_availability:'present'|'start_only'|'none'|null;
};
type DeliveryRow = { id: string; help_id: string; kind: "instruction" | "hint"; level: "P" | "E"; text: string; status: "issued" | "acknowledged" };
type AttemptRow = { id: string; question_id: string; number: number; response: LessonDraft; help_snapshot: LessonHelpSnapshot; checks: LessonChecks; submitted_at: Date | string };
type CommandRow = { session_id: string; client_request_id: string; action: LessonReceipt["action"]; request_digest: string; session_version: number; created_at: Date | string };
type ExposureRow = { kind: string; exposure_level: "seen" | "P" | "E" | "unknown"; delivery_status?: string | null; delivery_level?: "P" | "E" | null };
type StoredExposureRow = Omit<ExposureRow, "exposure_level"> & { exposure_level: ExposureRow["exposure_level"] | null; adult_help?: string | null };
type ExposureSummary = { level: LessonHelpSnapshot["priorExposureLevel"]; uncertainUpperBound: "P" | "E" | null };
const adultHelpLevel = (help: string | null | undefined) => help === "answer" ? "E" : help === "math_hint" ? "P" : help === "unknown" ? "unknown" : null;
function normalizeExposure<T extends StoredExposureRow>(row: T): (T & ExposureRow) | null {
  const level = row.exposure_level ?? adultHelpLevel(row.adult_help);
  return level ? { ...row, exposure_level: level } : null;
}
/** Keep uncertainty's upper bound when combining different episodes/sources.
 * Feedback and an unacknowledged strategy may be at most P; neither can erase a
 * known P from another source. Adult unknown or a possible answer remains
 * potentially E. A later none/access_only report never retracts either fact. */
function exposureSummary(rows: ExposureRow[]): ExposureSummary {
  const level = (row: ExposureRow) => row.kind === "help_issued" && row.delivery_status === "acknowledged" ? row.delivery_level! : row.exposure_level;
  const uncertain = rows.filter((row) => level(row) === "unknown");
  const couldExposeAnswer = uncertain.some((row) => row.kind !== "grading_feedback_issued" && !(row.kind === "help_issued" && row.delivery_level === "P"));
  const uncertainUpperBound = uncertain.length ? couldExposeAnswer ? "E" : "P" : null;
  const knownLevel = rows.some((row) => level(row) === "E") ? "E" : rows.some((row) => level(row) === "P") ? "P" : null;
  return { level: knownLevel === "E" ? "E" : couldExposeAnswer ? "unknown" : knownLevel ?? (uncertain.length ? "unknown" : rows.length ? "seen" : "none"), uncertainUpperBound };
}
const missing = () => new GenerationError("not_found", "没有找到这次课堂或操作记录。");
const conflict = () => new GenerationError("version_conflict", "课堂已在另一页面变化，请核对最新记录后继续。");
const blocked = (message: string) => new GenerationError("job_conflict", message);
const iso = (date: Date | string) => new Date(date).toISOString();
const receipt = (r: CommandRow): LessonReceipt => ({ clientRequestId: r.client_request_id, action: r.action, sessionVersion: r.session_version, appliedAt: iso(r.created_at) });
const summary = (r: SessionRow): LessonSessionSummary => ({ ...(r.preparation_id?{purpose:r.purpose,preparationId:r.preparation_id}:{}),
  ...(r.practice_id&&r.practice_candidate?{practice:{id:r.practice_id,title:r.practice_candidate.title,reason:r.practice_candidate.reason,kind:r.practice_candidate.kind,freshness:r.practice_candidate.freshness}}:{}),
  id: r.id, courseId: r.course_id, courseVersion: r.course_version, learnerId: r.learner_id, learnerCardVersion: r.learner_card_version, version: r.version, status: r.status, stepIndex: r.step_index, stepCount: r.mainline.length, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), completedAt: r.completed_at ? iso(r.completed_at) : null });
const attemptView = (a: AttemptRow): LessonAttempt => ({ id: a.id, questionId: a.question_id, number: a.number, first: a.number === 1, response: a.response, helpSnapshot: a.help_snapshot, checks: a.checks, submittedAt: iso(a.submitted_at) });

export class LessonSessionService {
  constructor(private readonly db: Db) {}
  private lock(user: string) { return `studyc:lessons:${user}`; }
  private async row(q: Queryable, user: string, set: string, id: string): Promise<SessionRow> {
    const [r] = await q.query<SessionRow>(`SELECT s.*,p.candidate AS practice_candidate FROM study_lesson_sessions s JOIN study_courses c ON c.id=s.course_id AND c.user_id=s.user_id AND c.study_set_id=s.study_set_id
      JOIN study_learners l ON l.id=s.learner_id AND l.user_id=s.user_id
      LEFT JOIN study_knowledge_practices p ON p.id=s.practice_id AND p.user_id=s.user_id AND p.learner_id=s.learner_id
      WHERE s.id=$1 AND s.user_id=$2 AND s.study_set_id=$3 AND ((s.purpose='formal' AND c.purpose='formal' AND c.status='confirmed') OR (s.purpose='diagnostic' AND c.purpose='diagnostic' AND c.status='draft' AND s.preparation_id=c.preparation_id))`, [id, user, set]);
    if (!r) throw missing();
    if (courseContentHash(r.content_snapshot) !== r.content_sha256 || courseContentHash(r.pack_snapshot) !== r.pack_sha256) throw blocked("课堂内容需要核对，请保留记录后重试。");
    if(r.adaptation_snapshot&&courseContentHash(r.adaptation_snapshot)!==r.adaptation_sha256)throw blocked('课堂适配快照需要核对。');
    return r;
  }
  private current(r: SessionRow) {
    const id = r.mainline[r.step_index];
    return id ? { id, step: studentStep(r.content_snapshot, id)!, teaching: r.pack_snapshot[id] } : null;
  }
  private fingerprints(r: SessionRow) {
    const current = this.current(r);
    if (!current) return { question: courseContentHash({ completed: true }), graph: null };
    const graph = current.step.usesPreviousGraph ? studentStep(r.content_snapshot, r.context_question_id)!.graph : current.step.graph;
    // Labels and question IDs are deliberately excluded from geometry identity.
    const graphHash = graph ? courseContentHash({ orientation: graph.orientation, offsets: graph.positions.map((p) => p.offset) }) : null;
    return { question: courseContentHash({ prompt: current.step.prompt, responseKind: current.teaching.responseKind, graphHash }), graph: graphHash };
  }
  private async event(q: Queryable, r: SessionRow, kind: string, data: Record<string, unknown>, level: "seen" | "P" | "E" | "unknown" | null = null, deliveryId: string | null = null) {
    const fp = this.fingerprints(r);
    await q.query(`INSERT INTO study_lesson_events(id,user_id,study_set_id,session_id,learner_id,sequence,step_index,question_id,kind,data,question_fingerprint,graph_fingerprint,exposure_level,delivery_id)
      VALUES($1,$2,$3,$4,$5,(SELECT coalesce(max(sequence),0)+1 FROM study_lesson_events WHERE session_id=$4),$6,$7,$8,$9,$10,$11,$12,$13)`,
    [randomUUID(), r.user_id, r.study_set_id, r.id, r.learner_id, r.step_index, this.current(r)?.id ?? null, kind, JSON.stringify(data), fp.question, fp.graph, level, deliveryId]);
  }
  private async issue(q: Queryable, r: SessionRow, help: SegmentLessonHelp, kind: "instruction" | "hint", provenance: { teachingTurnId: string; protocolVersion: string } | null = null) {
    const id = randomUUID();
    await q.query("INSERT INTO study_lesson_deliveries(id,user_id,study_set_id,session_id,step_index,question_id,help_id,kind,level,text) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [id, r.user_id, r.study_set_id, r.id, r.step_index, this.current(r)!.id, help.id, kind, help.level, help.text]);
    await this.event(q, r, "help_issued", { deliveryId: id, helpId: help.id, kind, level: help.level, text: help.text, delivery: "issued", ...(provenance ? { source: "teaching_agent", ...provenance } : {}) }, "unknown", id);
    return id;
  }
  private async reportAdultHelp(q: Queryable, r: SessionRow, draft: LessonDraft | null, action: "submit" | "pause" | "skip") {
    if (!draft) return;
    const level = adultHelpLevel(draft.adultHelp);
    if (level) await this.event(q, r, "adult_help_reported", { adultHelp: draft.adultHelp, source: "parent_report", action }, level);
  }
  private async enter(q: Queryable, r: SessionRow) {
    const current = this.current(r);
    if (!current) { await this.event(q, r, "completed", { message: "本次记录已保存。" }); return; }
    if(r.adaptation_snapshot&&['I01','I02'].includes(current.id)||r.path_version===3&&['assessment','review'].includes(current.step.kind)){
      const fp=this.fingerprints(r);
      const [used]=await q.query('SELECT id FROM study_lesson_events WHERE user_id=$1 AND learner_id=$2 AND graph_fingerprint=$3 LIMIT 1',[r.user_id,r.learner_id,fp.graph]);
      if(used)await this.event(q,r,'assessment_reclassified',{questionId:current.id,reason:'这张图已在此前显示，本次仅作练习，不作独立验收。',status:'no_fresh_question'});
    }
    await this.event(q, r, "step_presented", { questionId: current.id }, "seen");
    if (current.teaching.instruction) await this.issue(q, r, current.teaching.instruction, "instruction");
  }
  private deliveries(q: Queryable, r: SessionRow) {
    return q.query<DeliveryRow>("SELECT id,help_id,kind,level,text,status FROM study_lesson_deliveries WHERE session_id=$1 AND user_id=$2 AND step_index=$3 ORDER BY created_at,id", [r.id, r.user_id, r.step_index]);
  }
  private attempts(q: Queryable, r: SessionRow, all = false) {
    return q.query<AttemptRow>(`SELECT id,question_id,number,response,help_snapshot,checks,submitted_at FROM study_lesson_attempts WHERE session_id=$1 AND user_id=$2 ${all ? "" : "AND step_index=$3"} ORDER BY step_index,number`, all ? [r.id, r.user_id] : [r.id, r.user_id, r.step_index]);
  }
  private feedback(checks: LessonChecks) {
    const needs = Object.values(checks).some((c) => ["incomplete", "repeated", "invalid", "incorrect"].includes(c));
    return { text: needs ? "这次作答已保存。有些地方还可以再检查；你可以保留原来的想法，选择讲解，或先继续。" : "这次作答和想法已保存。你可以继续，或选择讲解再看一遍。", checks };
  }
  private async view(q: Queryable, r: SessionRow): Promise<LessonSessionView> {
    const current = this.current(r), attempts = await this.attempts(q, r), deliveries = await this.deliveries(q, r);
    if(current&&r.practice_candidate?.freshness==='seen'&&['assessment','review'].includes(current.step.kind)){
      current.step.kind='practice';current.step.title='用见过的图再练一次';
    }
    const [last] = await q.query<CommandRow>("SELECT * FROM study_lesson_commands WHERE session_id=$1 AND user_id=$2 ORDER BY created_at DESC,client_request_id DESC LIMIT 1", [r.id, r.user_id]);
    const delivery = deliveries.at(-1);
    let context = null;
    if (current?.step.usesPreviousGraph) {
      const [prior] = await q.query<{ response: LessonDraft }>("SELECT response FROM study_lesson_attempts WHERE session_id=$1 AND user_id=$2 AND question_id=$3 ORDER BY number DESC LIMIT 1", [r.id, r.user_id, r.context_question_id]);
      context = { questionId: r.context_question_id, step: studentStep(r.content_snapshot, r.context_question_id)!, answer: prior?.response ?? null };
    }
    const pending = deliveries.some((d) => d.status === "issued");
    const instructionReady = !current?.teaching.instruction || deliveries.some((d) => d.kind === "instruction" && d.status === "acknowledged");
    const active = r.status === "active";
    const reclassifications=r.adaptation_snapshot||r.path_version===3?await q.query<{question_id:string}>('SELECT question_id FROM study_lesson_events WHERE session_id=$1 AND user_id=$2 AND kind=\'assessment_reclassified\' ORDER BY sequence',[r.id,r.user_id]):[];
    const reclassified=reclassifications.find(e=>e.question_id===current?.id||e.question_id===context?.questionId);
    if(current&&reclassified?.question_id===current.id){current.step.kind='practice';current.step.title='用见过的图再练一次';if(current.step.presentation)current.step.presentation.notice='这张图已经显示过，本次是练习，不作为独立验收。';}
    if(context&&reclassified?.question_id===context.questionId){context.step.kind='practice';context.step.title='用见过的图再练一次';if(context.step.presentation)context.step.presentation.notice='这张图已经显示过，本次是练习，不作为独立验收。';}
    const [clarification]=r.purpose==='diagnostic'&&current?.id==='D01'?await q.query<{data:{answer:'yes'|'no'|'unsure'}}>('SELECT data FROM study_lesson_events WHERE session_id=$1 AND user_id=$2 AND kind=\'concept_clarification\' ORDER BY sequence LIMIT 1',[r.id,r.user_id]):[];
    const canClarify=r.purpose==='diagnostic'&&current?.id==='D01'&&!!attempts[0]&&needsConceptClarification(attemptView(attempts[0]))&&!clarification;
    return { ...summary(r), currentStep: current ? { ...current.step, responseKind: current.teaching.responseKind, context } : null,
      ...(r.adaptation_snapshot?{adaptation:{ruleVersion:r.adaptation_snapshot.ruleVersion,route:r.adaptation_snapshot.route,presentation:r.adaptation_snapshot.presentation,assessmentStatus:reclassifications.length?'no_fresh_question' as const:r.adaptation_snapshot.assessment.status==='unavailable'?'no_fresh_question' as const:r.adaptation_snapshot.assessment.status==='deferred'?'deferred' as const:'not_yet_assessed' as const}}:{}),
      ...(r.purpose==='diagnostic'&&current?.id==='D01'&&(canClarify||clarification)?{conceptClarification:{prompt:CONCEPT_CLARIFICATION_PROMPT,answer:clarification?.data.answer??null}}:{}),
      draft: r.draft, attempts: attempts.map(attemptView), feedback: attempts.length ? this.feedback(attempts.at(-1)!.checks) : null,
      delivery: delivery ? { deliveryId: delivery.id, helpId: delivery.help_id, kind: delivery.kind, level: delivery.level, text: delivery.text, status: delivery.status } : null,
      capabilities: { canSubmit: active && instructionReady, canNext: active && !pending && (attempts.length > 0 || !!current?.teaching.instruction && instructionReady), canSkip: active, canPause: active, canResume: r.status === "paused", canRequestHelp: active && !pending && !!current?.teaching.hints.some((h) => !deliveries.some((d) => d.help_id === h.id)),...(r.purpose==='diagnostic'?{canClarifyConcept:active&&canClarify}:{}) },
      lastOperation: last ? receipt(last) : null,
    };
  }
  private async command(q: Queryable, user: string, key: string, hash: string): Promise<CommandRow | null> {
    const [r] = await q.query<CommandRow>("SELECT * FROM study_lesson_commands WHERE user_id=$1 AND client_request_id=$2", [user, key]);
    if (r && r.request_digest !== hash) throw new GenerationError("idempotency_conflict", "同一次课堂操作的内容已变化，请核对原请求。");
    return r ?? null;
  }
  private async saveCommand(q: Queryable, r: SessionRow, key: string, action: LessonReceipt["action"], hash: string) {
    const [c] = await q.query<CommandRow>("INSERT INTO study_lesson_commands(user_id,client_request_id,study_set_id,session_id,action,request_digest,session_version) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *", [r.user_id, key, r.study_set_id, r.id, action, hash, r.version]);
    return receipt(c!);
  }
  private async outbox(q: Queryable, r: SessionRow) {
    const [seq] = await q.query<{ n: number }>("SELECT coalesce(max(sequence),0)::integer AS n FROM study_lesson_events WHERE session_id=$1", [r.id]);
    await q.query("INSERT INTO study_lesson_outbox(id,user_id,study_set_id,session_id,learner_id,session_version,topic,payload) VALUES($1,$2,$3,$4,$5,$6,'rebuild_learning_evidence.v1',$7)", [randomUUID(), r.user_id, r.study_set_id, r.id, r.learner_id, r.version, JSON.stringify({ schemaVersion: 1, learnerId: r.learner_id, sessionId: r.id, sessionVersion: r.version, throughSequence: seq!.n })]);
  }
  private async helpSnapshot(q: Queryable, r: SessionRow, answer: LessonDraft): Promise<LessonHelpSnapshot> {
    const fp = this.fingerprints(r), deliveries = await this.deliveries(q, r);
    const storedPrior = await q.query<StoredExposureRow & { graph_fingerprint: string | null; question_fingerprint: string }>(
      `SELECT e.kind,e.exposure_level,e.graph_fingerprint,e.question_fingerprint,d.status AS delivery_status,d.level AS delivery_level,
       CASE WHEN e.kind IN('paused','step_skipped') THEN e.data->'draft'->>'adultHelp' ELSE e.data->>'adultHelp' END AS adult_help
       FROM study_lesson_events e LEFT JOIN study_lesson_deliveries d ON d.id=e.delivery_id AND d.user_id=e.user_id
       WHERE e.user_id=$1 AND e.learner_id=$2 AND NOT(e.session_id=$3 AND e.step_index=$4)
       AND (e.exposure_level IS NOT NULL OR e.kind IN('answer_submitted','paused','step_skipped'))
       AND (e.question_fingerprint=$5 OR ($6::text IS NOT NULL AND e.graph_fingerprint=$6))`, [r.user_id, r.learner_id, r.id, r.step_index, fp.question, fp.graph]);
    // Read existing v34 trial records too; do not rewrite immutable old events.
    const prior = storedPrior.flatMap((row) => { const normalized = normalizeExposure(row); return normalized ? [normalized] : []; });
    const priorExposure = exposureSummary(prior), priorLevel = priorExposure.level;
    const currentAdultReports = await q.query<StoredExposureRow>(`SELECT kind,exposure_level,
      CASE WHEN kind IN('paused','step_skipped') THEN data->'draft'->>'adultHelp' ELSE data->>'adultHelp' END AS adult_help
      FROM study_lesson_events WHERE session_id=$1 AND user_id=$2 AND step_index=$3 AND kind IN('adult_help_reported','answer_submitted','paused','step_skipped')`, [r.id, r.user_id, r.step_index]);
    const currentAdultExposure = exposureSummary(currentAdultReports.flatMap((row) => { const normalized = normalizeExposure(row); return normalized ? [normalized] : []; }));
    const currentAdultLevel = currentAdultExposure.level;
    const acknowledgedLevel = deliveries.some((d) => d.status === "acknowledged" && d.level === "E") ? "E" : deliveries.some((d) => d.status === "acknowledged" && d.level === "P") || this.current(r)?.teaching.intrinsicHelp === "P" ? "P" : "I";
    const pending = deliveries.filter((d) => d.status === "issued");
    const [feedback] = await q.query("SELECT id FROM study_lesson_events WHERE session_id=$1 AND step_index=$2 AND kind='grading_feedback_issued' LIMIT 1", [r.id, r.step_index]);
    const knownE = acknowledgedLevel === "E" || answer.adultHelp === "answer" || priorLevel === "E" || currentAdultLevel === "E";
    const knownP = acknowledgedLevel === "P" || answer.adultHelp === "math_hint" || priorLevel === "P" || currentAdultLevel === "P";
    const uncertainE = answer.adultHelp === "unknown" || pending.some((d) => d.level === "E") || priorExposure.uncertainUpperBound === "E" || currentAdultExposure.uncertainUpperBound === "E";
    const independence = knownE ? "E" : uncertainE ? "unknown" : knownP ? "P" : pending.length || feedback || priorLevel === "unknown" || currentAdultLevel === "unknown" ? "unknown" : "I";
    return { adultHelp: answer.adultHelp, acknowledgedLevel, pendingDelivery: pending.length > 0, priorQuestionSeen: prior.some((e) => e.question_fingerprint === fp.question), priorGraphSeen: fp.graph !== null && prior.some((e) => e.graph_fingerprint === fp.graph), priorExposureLevel: priorLevel, independence };
  }
  async start(user: string, set: string, courseId: string, raw: unknown) {
    return this.db.tx(q=>this.startInTransaction(q,user,set,courseId,raw),this.lock(user));
  }
  private async requireReader(q:Queryable,user:string,learnerId:string,adult:'present'|'start_only'|'none'|null|undefined,strictUnknown:boolean){
    const [learner]=await q.query<{fields:{readingSupport:string|null}}>('SELECT fields FROM study_learners WHERE id=$1 AND user_id=$2 FOR SHARE',[learnerId,user]);
    if(!learner)throw missing();
    if((strictUnknown?learner.fields.readingSupport!=='self_read':learner.fields.readingSupport==='adult_read')&&adult!=='present')throw blocked('本课需要成人全程逐字读题；当前没有语音读题。请等能陪本节的成人在场后开课或恢复，备课和记录仍然保留。');
  }
  /** Internal preparation entry; browser callers never control diagnostic purpose. */
  async startInTransaction(q:Transaction,user:string,set:string,courseId:string,raw:unknown,options:{diagnosticPreparationId?:string}={}) {
    const input = startSchema.parse(raw); set = uuid.parse(set); courseId = uuid.parse(courseId);
    const hash = courseContentHash({ action: "start", set, courseId, expectedCourseVersion: input.expectedCourseVersion,...(input.childChoice?{childChoice:input.childChoice}:{}),...(input.adultAvailability?{adultAvailability:input.adultAvailability}:{}) });
      await requireVisibleSet(q, user, set);
      const [course] = await q.query<{ learner_id: string; learner_card_version: number; version: number; status: string;purpose:'formal'|'diagnostic';preparation_id:string|null; content_snapshot: ReviewedCourseTemplate; content_sha256: string }>("SELECT c.*,v.content_snapshot,v.content_sha256 FROM study_courses c JOIN study_course_versions v ON v.course_id=c.id AND v.version=c.version AND v.user_id=c.user_id AND v.study_set_id=c.study_set_id WHERE c.id=$1 AND c.user_id=$2 AND c.study_set_id=$3", [courseId, user, set]);
      if (!course) throw missing();
      const diagnostic=course.purpose==='diagnostic';
      if(diagnostic&&options.diagnosticPreparationId!==course.preparation_id||!diagnostic&&options.diagnosticPreparationId)throw missing();
      const old = await this.command(q, user, input.clientRequestId, hash);
      if (old) return { session: await this.view(q, await this.row(q, user, set, old.session_id)), receipt: receipt(old), replayed: true };
      if (course.version !== input.expectedCourseVersion) throw conflict();
      if (!diagnostic&&course.status !== "confirmed") throw blocked("请先由家长确认课程，再开始课堂。");
      if(input.childChoice&&(!course.preparation_id||diagnostic))throw new GenerationError('invalid_input','只有正式适配课程可在首次开课前选择学习方式。');
      const [open] = await q.query<{ id: string }>("SELECT id FROM study_lesson_sessions WHERE user_id=$1 AND course_id=$2 AND path_version<>3 AND status IN('active','paused')", [user, courseId]);
      if (open) {
        const r = await this.row(q, user, set, open.id);
        if(input.childChoice&&courseContentHash(input.childChoice)!==courseContentHash(r.child_choice))throw blocked('这次课堂已经开始，原题和记录已保留；不能改变已显示内容的学习方式。');
        await this.requireReader(q,user,r.learner_id,input.adultAvailability??r.adult_availability,!!r.preparation_id);
        const saved = await this.saveCommand(q, r, input.clientRequestId, "start", hash);
        return { session: await this.view(q, r), receipt: saved, replayed: true };
      }
      if (courseContentHash(course.content_snapshot) !== course.content_sha256) throw blocked("课程内容需要核对。");
      validateReviewedCourse(course.content_snapshot);
      let pack=createSegmentLessonPack('I01'),content=course.content_snapshot,sequence:QID[]=diagnostic?['D01','D03']:[...mainline],contextId:'I01'|'I02'='I01',adaptation:AdaptivePlan|null=null,adult=input.adultAvailability??null;
      if(course.preparation_id&&!diagnostic){
        const {derivePreparationInTransaction}=await import('./lesson-preparations.js');
        const derived=await derivePreparationInTransaction(q,user,set,course.preparation_id,input.childChoice,input.adultAvailability);
        if(derived.row.formal_course_id!==courseId||derived.row.status!=='built')throw missing();
        ({pack,template:content,mainline:sequence,plan:adaptation}=derived.build);contextId=adaptation.contextQuestionId;adult=derived.input.settings.adultAvailability;
      }
      await this.requireReader(q,user,course.learner_id,adult,!!course.preparation_id);
      const id=randomUUID();
      await q.query(`INSERT INTO study_lesson_sessions(id,user_id,study_set_id,course_id,course_version,learner_id,learner_card_version,version,status,step_index,mainline,context_question_id,content_snapshot,content_sha256,pack_snapshot,pack_sha256,purpose,preparation_id,path_version,adaptation_snapshot,adaptation_sha256,child_choice,adult_availability)
        VALUES($1,$2,$3,$4,$5,$6,$7,1,'active',0,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`, [id, user, set, courseId, course.version, course.learner_id, course.learner_card_version, JSON.stringify(sequence),contextId,JSON.stringify(content),courseContentHash(content),JSON.stringify(pack),courseContentHash(pack),course.purpose,course.preparation_id,course.preparation_id?2:1,adaptation?JSON.stringify(adaptation):null,adaptation?courseContentHash(adaptation):null,input.childChoice?JSON.stringify(input.childChoice):null,adult]);
      const r = await this.row(q, user, set, id);
      await this.event(q, r, "started", { courseVersion: r.course_version, learnerCardVersion: r.learner_card_version,...(r.preparation_id?{purpose:r.purpose,preparationId:r.preparation_id,childChoice:r.child_choice,adultAvailability:adult}:{}) });
      await this.enter(q, r);
      const saved = await this.saveCommand(q, r, input.clientRequestId, "start", hash);
      await this.outbox(q, r);
      return { session: await this.view(q, r), receipt: saved, replayed: false };
  }
  /** Internal short-class entry. Only a persisted, owned recommendation can
   * select a path; the client and model cannot submit arbitrary question IDs. */
  async startKnowledgePracticeInTransaction(q:Transaction,user:string,practiceId:string,adult:'present'|'start_only'|'none') {
    const [practice]=await q.query<{id:string;study_set_id:string;learner_id:string;course_id:string;session_id:string|null;candidate:KnowledgePracticeCandidate;candidate_sha256:string;
      learner_card_version:number;course_version:number;content_snapshot:ReviewedCourseTemplate;content_sha256:string}>(`SELECT p.*,c.learner_card_version,c.version AS course_version,v.content_snapshot,v.content_sha256
      FROM study_knowledge_practices p JOIN study_courses c ON c.id=p.course_id AND c.user_id=p.user_id AND c.study_set_id=p.study_set_id AND c.learner_id=p.learner_id
      JOIN study_course_versions v ON v.course_id=c.id AND v.version=c.version AND v.user_id=c.user_id AND v.study_set_id=c.study_set_id
      WHERE p.id=$1 AND p.user_id=$2 AND c.status='confirmed' AND c.purpose='formal' FOR UPDATE OF p`,[uuid.parse(practiceId),user]);
    if(!practice)throw missing();await requireVisibleSet(q,user,practice.study_set_id);
    if(practice.session_id)return this.getInTransaction(q,user,practice.study_set_id,practice.session_id);
    const [open]=await q.query("SELECT id FROM study_lesson_sessions WHERE user_id=$1 AND learner_id=$2 AND path_version=3 AND status IN('active','paused')",[user,practice.learner_id]);
    if(open)throw blocked('已经有一节短练习正在进行，请先从学习卡继续完成它。');
    if(courseContentHash(practice.candidate)!==practice.candidate_sha256||courseContentHash(practice.content_snapshot)!==practice.content_sha256)throw blocked('练习内容需要核对，请保留记录后重试。');
    const candidate=knowledgePracticeCandidateSchema.parse(practice.candidate),sequence=candidate.questionIds;
    validateReviewedCourse(practice.content_snapshot);
    await this.requireReader(q,user,practice.learner_id,adult,true);
    const contextId=sequence.includes('I02')?'I02':'I01';
    if(sequence.some(id=>id==='I03'||id==='I04')&&!sequence.includes(contextId))throw blocked('练习缺少前面的独立题，请重新安排。');
    const pack=createSegmentLessonPack(contextId),id=randomUUID();
    await q.query(`INSERT INTO study_lesson_sessions(id,user_id,study_set_id,course_id,course_version,learner_id,learner_card_version,version,status,step_index,mainline,context_question_id,content_snapshot,content_sha256,pack_snapshot,pack_sha256,purpose,path_version,practice_id,adult_availability)
      VALUES($1,$2,$3,$4,$5,$6,$7,1,'active',0,$8,$9,$10,$11,$12,$13,'formal',3,$14,$15)`,[id,user,practice.study_set_id,practice.course_id,practice.course_version,practice.learner_id,practice.learner_card_version,JSON.stringify(sequence),contextId,JSON.stringify(practice.content_snapshot),practice.content_sha256,JSON.stringify(pack),courseContentHash(pack),practice.id,adult]);
    const r=await this.row(q,user,practice.study_set_id,id);
    await this.event(q,r,'started',{courseVersion:r.course_version,learnerCardVersion:r.learner_card_version,practiceId:practice.id,goal:candidate.reason});
    await this.enter(q,r);await this.outbox(q,r);
    return this.view(q,r);
  }
  // READ COMMITTED starts a new snapshot for every statement. Coordinate these
  // projections with writers so a receipt/attempt cannot overtake its session row.
  async get(user: string, set: string, id: string) {
    uuid.parse(set); uuid.parse(id);
    return this.db.tx(q=>this.getInTransaction(q,user,set,id),this.lock(user));
  }
  /** Caller must already serialize with lesson writers or lock the session row. */
  async getInTransaction(q:Queryable,user:string,set:string,id:string){await requireVisibleSet(q,user,set);return this.view(q,await this.row(q,user,set,id));}
  async operation(user: string, set: string, id: string, key: string) {
    uuid.parse(set); uuid.parse(id); key = uuid.parse(key);
    return this.db.tx(q=>this.operationInTransaction(q,user,set,id,key),this.lock(user));
  }
  /** Caller must already serialize with lesson writers or lock the session row. */
  async operationInTransaction(q:Queryable,user:string,set:string,id:string,key:string){
      await requireVisibleSet(q, user, set); const r = await this.row(q, user, set, id);
      const [op] = await q.query<CommandRow>("SELECT * FROM study_lesson_commands WHERE user_id=$1 AND session_id=$2 AND client_request_id=$3", [user, id, key]);
      if (!op) throw missing();
      return { session: await this.view(q, r), receipt: receipt(op) };
  }
  async record(user: string, set: string, id: string): Promise<LessonRecord> {
    uuid.parse(set); uuid.parse(id);
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set); const r = await this.row(q, user, set, id);
      const events = await q.query<{ id: string; sequence: number; kind: string; question_id: string | null; created_at: Date | string; data: Record<string, unknown> }>("SELECT id,sequence,kind,question_id,created_at,data FROM study_lesson_events WHERE session_id=$1 AND user_id=$2 ORDER BY sequence", [id, user]);
      return { session: summary(r), attempts: (await this.attempts(q, r, true)).map(attemptView), events: events.map((e) => ({ id: e.id, sequence: e.sequence, kind: e.kind, questionId: e.question_id, createdAt: iso(e.created_at), data: e.data })) };
    }, this.lock(user));
  }
  /** A model chooses an allowed action. Only this transaction can deliver its
   * reviewed text, under the frozen lesson/card/epoch and normal exposure log. */
  async acceptAgentTurn(user: string, set: string, id: string, turnId: string, raw: unknown) {
    const input = z.object({ clientRequestId: uuid, expectedSessionVersion: version }).strict().parse(raw);
    set = uuid.parse(set); id = uuid.parse(id); turnId = uuid.parse(turnId);
    const hash = courseContentHash({ action: "accept_agent_turn", set, session: id, turnId, input });
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      let r = await this.row(q, user, set, id);
      const turn = await new TeachingMappings(this.db).getTurnInTransaction(q, user, set, id, turnId);
      const [epoch] = await q.query("SELECT epoch FROM study_memory_epochs WHERE user_id=$1 AND epoch=$2 AND state='active' FOR SHARE", [user, turn.epoch]);
      const [binding] = await q.query("SELECT id FROM study_teaching_agent_bindings WHERE id=$1 AND user_id=$2 AND learner_id=$3 AND epoch=$4 AND status='ready' FOR SHARE", [turn.agent_binding_id, user, r.learner_id, turn.epoch]);
      const stale = async () => {
        await q.query("UPDATE study_lesson_agent_turns SET disposition='discarded',updated_at=now() WHERE id=$1 AND user_id=$2 AND disposition='active'", [turnId, user]);
        return { status: "stale" as const, session: await this.view(q, r) };
      };
      // Reset/deletion wins even over a previously successful POST key.
      if (!epoch || turn.disposition === "discarded" || turn.disposition === "delivered" && !binding) return stale();
      const old = await this.command(q, user, input.clientRequestId, hash);
      if (old) return { status: "applied" as const, session: await this.view(q, r), receipt: receipt(old), replayed: true };
      if (turn.disposition === "delivered") {
        const [original] = await q.query<CommandRow>("SELECT * FROM study_lesson_commands WHERE session_id=$1 AND user_id=$2 AND session_version=$3 AND action='request_help' ORDER BY created_at LIMIT 1", [id, user, turn.delivered_session_version]);
        if (!original) throw blocked("这段帮助的保存记录需要核对，当前作答仍然保留。");
        return { status: "applied" as const, session: await this.view(q, r), receipt: receipt(original), replayed: true };
      }
      if (turn.job_status !== "succeeded" || !turn.result) throw blocked("这次帮助尚未准备好，请稍后核对或继续使用标准讲解。");
      if (!binding) return stale();
      if (input.expectedSessionVersion !== r.version) throw conflict();
      const current = this.current(r);
      const [learner] = await q.query<{ version: number }>("SELECT version FROM study_learners WHERE id=$1 AND user_id=$2 FOR SHARE", [r.learner_id, user]);
      const snapshot = validateTeachingSnapshot(turn.context_snapshot, { userId: user, studySetId: set, sessionId: id, learnerId: r.learner_id, epoch: turn.epoch, bindingId: turn.agent_binding_id });
      if (r.status !== "active" || !current || snapshot.scope.sessionVersion !== r.version || snapshot.scope.questionId !== current.id
        || snapshot.scope.courseId !== r.course_id || snapshot.scope.courseVersion !== r.course_version
        || snapshot.scope.learnerCardVersion !== learner?.version || snapshot.snapshotSha256 !== turn.context_sha256) return stale();
      try { await assertKnowledgeContextCurrent(q,snapshot); } catch { return stale(); }
      const result = validateTeachingOutput(turn.result, snapshot);
      let deliveryId: string | null = null;
      if (result.action.type === "show_approved_help") {
        const selectedHelpId = result.action.helpId;
        const chosen = snapshot.allowedHelp.find((help) => help.id === selectedHelpId)!;
        const deliveries = await this.deliveries(q, r);
        const next = current.teaching.hints.find((help) => !deliveries.some((delivery) => delivery.help_id === help.id));
        if (deliveries.some((delivery) => delivery.status === "issued") || !next || next.id !== chosen.id || next.level !== chosen.level || next.text !== chosen.text) return stale();
        deliveryId = await this.issue(q, r, next, "hint", { teachingTurnId: turnId, protocolVersion: TEACHING_PROTOCOL_VERSION });
      }
      if(result.action.type==='schedule_practice') {
        if(!snapshot.knowledgeContext)return stale();
        const {scheduleKnowledgePracticeInTransaction}=await import('./knowledge-practices.js');
        await scheduleKnowledgePracticeInTransaction(q,{user,learner:r.learner_id,studySetId:set,courseId:r.course_id,sourceSessionId:id,
          sourceKey:`agent:${turnId}`,source:'agent',guidance:snapshot.knowledgeContext,candidateId:result.action.candidateId});
      }
      // The reason is a parent-only tentative proposal. It never enters the
      // student view, learner facts, or a mathematical delivery body.
      await this.event(q, r, "teaching_agent_decision", { teachingTurnId: turnId, protocolVersion: TEACHING_PROTOCOL_VERSION, action: result.action, parentReason: result.parentReason, source: "model_proposal" });
      const updated = await q.query("UPDATE study_lesson_sessions SET version=version+1,updated_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND version=$3 RETURNING id", [id, user, r.version]);
      if (!updated.length) throw conflict();
      r = await this.row(q, user, set, id);
      await q.query("UPDATE study_lesson_agent_turns SET disposition='delivered',delivery_id=$3,delivered_session_version=$4,updated_at=now() WHERE id=$1 AND user_id=$2 AND disposition='active'", [turnId, user, deliveryId, r.version]);
      const saved = await this.saveCommand(q, r, input.clientRequestId, "request_help", hash);
      await this.outbox(q, r);
      return { status: "applied" as const, session: await this.view(q, r), receipt: saved, replayed: false };
    }, this.lock(user));
  }
  async act(user: string, set: string, id: string, raw: unknown) {
    const input = actionSchema.parse(raw) as LessonAction; set = uuid.parse(set); id = uuid.parse(id);
    const hash = courseContentHash({ session: id, set, input });
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set); let r = await this.row(q, user, set, id);
      const old = await this.command(q, user, input.clientRequestId, hash);
      if (old) return { session: await this.view(q, r), receipt: receipt(old), replayed: true };
      if (r.version !== input.expectedVersion || this.current(r)?.id !== input.stepId) throw conflict();
      if (r.status === "completed" || input.action === "resume" && r.status !== "paused" || input.action !== "resume" && r.status !== "active") throw blocked("课堂状态已变化，请先恢复或核对记录。");
      const current = this.current(r)!, before = r.version;
      let status: SessionRow["status"] = r.status;
      let index = r.step_index, draft = r.draft,adultAvailability=r.adult_availability;
      if (input.action === "submit") {
        const view = await this.view(q, r);
        if (!view.capabilities.canSubmit) throw blocked("请先查看并确认当前教学讲解，再提交。");
        const list = await this.attempts(q, r);
        if (list.length >= 100) throw new GenerationError("quota_exceeded", "本题记录已很多，请保存后换个时段继续。");
        const graph = current.step.usesPreviousGraph ? studentStep(r.content_snapshot, r.context_question_id)!.graph : current.step.graph;
        const response = input.answer, evaluated = assessLessonAnswer(current.id, current.teaching.responseKind, graph, response);
        await this.reportAdultHelp(q, r, response, "submit");
        const help = await this.helpSnapshot(q, r, response), aid = randomUUID(), fp = this.fingerprints(r);
        await q.query("INSERT INTO study_lesson_attempts(id,user_id,study_set_id,session_id,step_index,question_id,number,response,help_snapshot,checks,analysis,question_fingerprint,graph_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)", [aid, user, set, id, r.step_index, current.id, list.length + 1, JSON.stringify(response), JSON.stringify(help), JSON.stringify(evaluated.checks), evaluated.analysis === null ? null : JSON.stringify(evaluated.analysis), fp.question, fp.graph]);
        await this.event(q, r, "answer_submitted", { attemptId: aid, number: list.length + 1, first: list.length === 0, adultHelp: response.adultHelp });
        // Feedback can be returned after the first answer. Its delivery is not
        // asserted without an acknowledgement; future episodes stay conservative.
        await this.event(q, r, "grading_feedback_issued", { checks: evaluated.checks, delivery: "unconfirmed" }, "unknown");
        draft = response;
      } else if (input.action === "request_help") {
        const deliveries = await this.deliveries(q, r);
        if (deliveries.some((d) => d.status === "issued")) throw blocked("已有讲解等待确认显示，请先核对当前内容。");
        const help = current.teaching.hints.find((h) => !deliveries.some((d) => d.help_id === h.id));
        if (!help) throw blocked("本题讲解已经提供；可以保留记录、继续或暂停。");
        await this.issue(q, r, help, "hint");
      } else if (input.action === "ack_help") {
        const d = (await this.deliveries(q, r)).find((d) => d.id === input.deliveryId);
        if (!d || d.status !== "issued") throw blocked("这条讲解不属于当前待确认内容，请重新读取课堂。");
        await q.query("UPDATE study_lesson_deliveries SET status='acknowledged',acknowledged_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND status='issued'", [d.id, user]);
        await this.event(q, r, "help_acknowledged", { deliveryId: d.id, helpId: d.help_id, kind: d.kind, level: d.level, delivery: "acknowledged" }, d.level, d.id);
      } else if(input.action==='clarify_concept'){
        const first=(await this.attempts(q,r))[0];
        if(r.purpose!=='diagnostic'||current.id!=='D01'||!first||!needsConceptClarification(attemptView(first)))throw blocked('先保留这道诊断的首次找法，再按需要做中性核查。');
        if((await q.query("SELECT id FROM study_lesson_events WHERE session_id=$1 AND kind='concept_clarification' LIMIT 1",[r.id])).length)throw blocked('这次中性核查已经保存，原回答不会被覆盖。');
        const [reportedMathHelp]=await q.query("SELECT id FROM study_lesson_events WHERE session_id=$1 AND step_index=$2 AND kind='adult_help_reported' AND exposure_level IN('P','E','unknown') LIMIT 1",[r.id,r.step_index]);
        const eligibleIndependent=['none','access_only'].includes(input.adultHelp)&&!reportedMathHelp&&(await this.deliveries(q,r)).length===0;
        const helpLevel=adultHelpLevel(input.adultHelp);
        if(helpLevel)await this.event(q,r,'adult_help_reported',{adultHelp:input.adultHelp,source:'parent_report',action:'clarify_concept'},helpLevel);
        await this.event(q,r,'concept_clarification',{attemptId:first.id,answer:input.answer,adultHelp:input.adultHelp,eligibleIndependent,promptVersion:'segment-concept-check-v1',prompt:CONCEPT_CLARIFICATION_PROMPT});
      } else if (input.action === "pause") {
        status = "paused"; draft = input.draft;
        await this.reportAdultHelp(q, r, input.draft, "pause");
        await this.event(q, r, "paused", { draft: input.draft });
      } else if (input.action === "resume") {
        await this.requireReader(q,user,r.learner_id,input.adultAvailability,!!r.preparation_id||r.path_version===3);
        adultAvailability=input.adultAvailability??r.adult_availability;
        status = "active"; await this.event(q, r, "resumed", {...(input.adultAvailability?{adultAvailability:input.adultAvailability}:{})});
      } else {
        if (input.action === "next" && !(await this.view(q, r)).capabilities.canNext) throw blocked("请先提交作答、确认教学，或明确跳过当前任务。");
        if (input.action === "skip") await this.reportAdultHelp(q, r, input.draft, "skip");
        await this.event(q, r, input.action === "skip" ? "step_skipped" : "step_advanced", input.action === "skip" ? { draft: input.draft } : {});
        index += 1; draft = null;
        if (index === r.mainline.length) status = "completed";
      }
      const changed = await q.query("UPDATE study_lesson_sessions SET version=version+1,status=$4,step_index=$5,draft=$6,adult_availability=$7,updated_at=clock_timestamp(),completed_at=CASE WHEN $4='completed' THEN clock_timestamp() ELSE NULL END WHERE id=$1 AND user_id=$2 AND version=$3 RETURNING id", [id, user, before, status, index, draft === null ? null : JSON.stringify(draft),adultAvailability]);
      if (!changed.length) throw conflict();
      r = await this.row(q, user, set, id);
      if (index !== r.mainline.indexOf(current.id)) await this.enter(q, r);
      const saved = await this.saveCommand(q, r, input.clientRequestId, input.action, hash);
      await this.outbox(q, r);
      return { session: await this.view(q, r), receipt: saved, replayed: false };
    }, this.lock(user));
  }
}
