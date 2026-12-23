import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Queryable, Transaction } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { resolveReviewedMarketSource } from "../market-courses/catalogue.js";
import { assertApprovedRelease, packageContentHash } from "../market-courses/packages.js";
import { fractionTaskFingerprints, gradeFractionTask, type FractionGrade } from "../market-courses/grader.js";
import {
  REVIEWED_CLASSROOM_VERSION, hasReviewedClassroomRuntime, reviewedStepNames, reviewedStartSchema, reviewedActionSchema, draftStateSchema,
  chooseInitialPath, chooseDiagnosticPath, type PathDecision, type ReviewedSessionPlan, type ReviewedReceipt,
  selectPracticeSchema,
} from "../market-courses/session-contracts.js";
import { compilePractice, validatePracticeChange, PracticeProposalError, practiceDifficulty, practiceDefinitionSchema, readPractice, publicPractice, practiceSource, practiceFingerprint, practiceMathFingerprint, practiceOriginalVariationFingerprint, gradePractice, type PracticeState } from "../market-courses/practice.js";
import { learnerFields, EMPTY_LEARNER_FIELDS, type LearnerFields } from "./learner.js";
import { requireActiveUser } from "./identity.js";
import { ensureLearnerIdentity } from "./learner-identity.js";
import { readOwnedCourseKnowledge } from "./openmaic-course-context.js";
import { projectPaEvidence } from "../pa/projection.js";

const uuid = z.uuid().transform(s => s.toLowerCase());
const iso = (v: Date | string) => new Date(v).toISOString();
const json = (v: unknown) => JSON.stringify(v);
const same = (a: unknown, b: unknown) => courseContentHash(a) === courseContentHash(b);
const missing = () => new GenerationError("not_found", "没有找到这节课程或课堂记录。");
const conflict = () => new GenerationError("version_conflict", "课堂已变化，请读取最新进度后继续。");
const blocked = (message: string) => new GenerationError("job_conflict", message);
type Row = { id: string; user_id: string; course_id: string; course_version: number; learner_id: string; learner_card_version: number | null;
  version: number; status: "active" | "paused" | "completed"; step_index: number; step_ids: string[];
  content_snapshot: ReviewedSessionPlan; content_sha256: string; draft: z.infer<typeof draftStateSchema>;
  created_at: Date | string; updated_at: Date | string; completed_at: Date | string | null };
type Attempt = { id: string; step_id: string; number: number; response: Record<string, unknown>;
  grade: Extract<FractionGrade, { recordAttempt: true }>; help_level: "I" | "P" | "E" | "unknown"; created_at: Date | string };
type Delivery = { id: string; step_id: string; help_id: string; level: "P" | "E"; text: string; status: "issued" | "acknowledged";
  source: "reviewed_course" | "model"; created_at: Date | string; acknowledged_at: Date | string | null };
type Event = { id: string; step_id: string; sequence: number; kind: string; data: Record<string, unknown>; created_at: Date | string };
export type { Row as ReviewedSessionRow, Attempt as ReviewedAttemptRow, Event as ReviewedEventRow };
type Command = { client_request_id: string; session_id: string; action: ReviewedReceipt["action"]; request_digest: string; session_version: number; created_at: Date | string };
const receipt = (c: Command): ReviewedReceipt => ({ clientRequestId: c.client_request_id, action: c.action, sessionVersion: c.session_version, appliedAt: iso(c.created_at) });

/** Ownership-scoped dispatch; unknown/foreign IDs still reach the normal 404 path. */
export async function isReviewedClassroom(q: Queryable, user: string, id: string) {
  const [row] = await q.query("SELECT id FROM study_classroom_sessions WHERE id=$1 AND user_id=$2 AND content_snapshot->>'schemaVersion'=$3", [uuid.parse(id), uuid.parse(user), REVIEWED_CLASSROOM_VERSION]);
  return !!row;
}

/** Same identity, immutable history tables and per-account lesson lock as native classrooms. */
export class ReviewedMarketClassroomService {
  constructor(private readonly db: Db) {}
  private lock(user: string) { return `studyc:lessons:${user}`; }
  private name(r: Row) { return reviewedStepNames[r.step_index] ?? null; }
  private task(r: Row) { return r.content_snapshot.release.tasks.find(t => t.id === this.name(r)) ?? null; }
  private stepId(r: Row) { return r.step_ids[Math.min(r.step_index, r.step_ids.length - 1)]!; }

  private async row(q: Queryable, user: string, id: string): Promise<Row> {
    const [r] = await q.query<Row>("SELECT * FROM study_classroom_sessions WHERE id=$1 AND user_id=$2", [id, user]);
    if (!r || !hasReviewedClassroomRuntime(r.content_snapshot)) throw missing();
    const p = r.content_snapshot;
    if (p.visibility !== "server_private" || p.ownerId !== user || p.learner.id !== r.learner_id || p.learner.cardVersion !== r.learner_card_version
      || p.source.kind !== "reviewed_market_course" || p.source.courseId !== r.course_id || p.source.version !== r.course_version
      || p.source.courseId !== p.release.courseId || p.source.releaseId !== p.release.releaseId || p.source.version !== p.release.version
      || p.release.contentStatus !== "reviewed" || courseContentHash(p) !== r.content_sha256 || packageContentHash(p.release) !== p.source.contentSha256
      || !same(r.step_ids, reviewedStepNames.map(n => `${r.course_id}:${n}`)) || p.learner.cardSha256 !== courseContentHash({ version: p.learner.cardVersion, fields: p.learner.fields }))
      throw blocked("课堂快照需要核对，原有记录已保留。");
    draftStateSchema.parse(r.draft);
    return r;
  }
  private async event(q: Queryable, r: Row, kind: string, data: Record<string, unknown>) {
    const index = Math.min(r.step_index, r.step_ids.length - 1);
    await q.query(`INSERT INTO study_classroom_events(user_id,session_id,sequence,step_index,step_id,kind,data)
      VALUES($1,$2,(SELECT coalesce(max(sequence),0)+1 FROM study_classroom_events WHERE session_id=$2),$3,$4,$5,$6)`,
    [r.user_id, r.id, index, r.step_ids[index], kind, json(data)]);
  }
  private async enter(q: Queryable, r: Row) {
    const task = this.task(r);
    await this.event(q, r, "step_presented", { runtime: REVIEWED_CLASSROOM_VERSION, ...(task ? fractionTaskFingerprints(task) : {}), presentation: "issued" });
  }
  private async oldCommand(q: Queryable, user: string, key: string, digest: string) {
    const [c] = await q.query<Command>("SELECT * FROM study_classroom_commands WHERE user_id=$1 AND client_request_id=$2", [user, key]);
    if (c && c.request_digest !== digest) throw new GenerationError("idempotency_conflict", "同一次课堂请求的内容已变化，请核对原请求。");
    return c ?? null;
  }
  private async saveCommand(q: Queryable, r: Row, key: string, action: ReviewedReceipt["action"], digest: string) {
    const [c] = await q.query<Command>(`INSERT INTO study_classroom_commands(user_id,client_request_id,session_id,action,request_digest,session_version)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [r.user_id, key, r.id, action, digest, r.version]);
    // MKT-004 will add the fraction evidence adapter + transactional KS outbox.
    // Keeping attempts/events now must not pretend they are supported KS evidence already.
    return receipt(c!);
  }
  private async facts(q: Queryable, r: Row) {
    const [attempts, deliveries, events] = await Promise.all([
      q.query<Attempt>("SELECT * FROM study_classroom_attempts WHERE session_id=$1 AND user_id=$2 ORDER BY step_index,number", [r.id, r.user_id]),
      q.query<Delivery>("SELECT * FROM study_classroom_deliveries WHERE session_id=$1 AND user_id=$2 ORDER BY created_at,id", [r.id, r.user_id]),
      q.query<Event>("SELECT * FROM study_classroom_events WHERE session_id=$1 AND user_id=$2 ORDER BY sequence", [r.id, r.user_id]),
    ]);
    return { attempts, deliveries, events };
  }
  private async view(q: Queryable, r: Row) {
    const { attempts, deliveries, events } = await this.facts(q, r), p = r.content_snapshot, task = this.task(r), name = this.name(r);
    const currentAttempts = attempts.filter(a => a.step_id === this.stepId(r));
    const currentDeliveries = deliveries.filter(d => d.step_id === this.stepId(r));
    const last = currentAttempts.at(-1);
    const lastEvent = last && events.find(e => e.kind === "answer_submitted" && e.data.attemptId === last.id);
    const submittedCurrent = !!lastEvent && lastEvent.data.draftRevision === r.draft.revision && same(last!.response, r.draft.answer);
    const pending = currentDeliveries.find(d => d.status === "issued");
    const decisionEvent = events.find(e => e.kind === "path_selected");
    const decision = decisionEvent ? decisionEvent.data.decision as PathDecision : p.initialDecision;
    const active = r.status === "active";
    const practice = readPractice(events, this.stepId(r));
    let currentStep: Record<string, unknown> | null = null;
    if (name) {
      currentStep = { id: this.stepId(r), name, phase: task ? "tasks" : name, title: p.release.metadata.title };
      if (task) {
        // Deliberate current-question allowlist: never copy task hints, targets or grader policy.
        currentStep.task = { id: task.id, kind: task.kind, title: task.title, prompt: task.prompt,
          ...(task.mathOperation ? { mathOperation: task.mathOperation } : {}),
          wholePortion: task.wholePortion, partPortion: task.partPortion,
          ...(task.kind === "reference_choice" ? { options: task.options } : task.kind === "area_fraction" ? { diagram: task.diagram } : { operations: task.operations }) };
      } else if (name === "opening") currentStep.objectives = p.release.metadata.objectives;
      else if (name === "teaching") currentStep.teaching = { example: p.release.teaching.example,
        text: decision.path === "supplement" ? [...p.release.teaching.supplement, ...p.release.teaching.standard] : p.release.teaching.standard };
      else if (name === "report") currentStep.notice = "本次作答已保存；完成课程不等于完全掌握。";
    }
    const result = {
      runtime: REVIEWED_CLASSROOM_VERSION, id: r.id, courseId: r.course_id, courseVersion: r.course_version, title: p.release.metadata.title,
      source: p.source, learnerId: r.learner_id, learnerCardVersion: r.learner_card_version,
      version: r.version, status: r.status, stepIndex: r.step_index, stepCount: r.step_ids.length,
      adaptation: { ...decision, selectedAfterDiagnosis: !!decisionEvent }, presentation: p.presentation,
      currentStep, draft: r.draft, practice: practice ? publicPractice(practice, active) : null,
      attempts: currentAttempts.map(a => ({ id: a.id, stepId: a.step_id, number: a.number, first: a.number === 1, answer: a.response,
        grade: { status: a.grade.status, checks: a.grade.checks, feedback: a.grade.feedback }, helpLevel: a.help_level, createdAt: iso(a.created_at) })),
      deliveries: currentDeliveries.map(d => ({ id: d.id, helpId: d.help_id, ordinal: d.source === "reviewed_course" ? Number(d.help_id.split(":").at(-1)) : null, level: d.level,
        text: d.text, status: d.status, source: d.source, createdAt: iso(d.created_at), acknowledgedAt: d.acknowledged_at ? iso(d.acknowledged_at) : null })),
      progress: { attemptedTasks: new Set(attempts.map(a => a.step_id)).size, totalTasks: p.release.tasks.length,
        submissionCount: attempts.length, acknowledgedHints: deliveries.filter(d => d.status === "acknowledged").length },
      capabilities: { canSaveDraft: active && !!task && !practice, canSubmit: active && !!task && !practice && r.draft.answer !== null && !pending && !submittedCurrent,
        canNext: active && !practice && !pending && (!task || submittedCurrent && last!.grade.advanceAllowed),
        canRequestHelp: active && !!task && !practice && !pending && currentDeliveries.filter(d => d.source === "reviewed_course").length < task.hints.length,
        canPause: active, canResume: r.status === "paused", canFinish: r.status !== "completed" },
      createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), completedAt: r.completed_at ? iso(r.completed_at) : null,
    };
    return result;
  }

  async start(user: string, raw: unknown, hooks: { beforeCreate?: () => void | Promise<void> } = {}) {
    user = uuid.parse(user);
    const input = reviewedStartSchema.parse(raw), digest = courseContentHash({ runtime: REVIEWED_CLASSROOM_VERSION, action: "start", input });
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const old = await this.oldCommand(q, user, input.clientRequestId, digest);
      if (old) return { session: await this.view(q, await this.row(q, user, old.session_id)), receipt: receipt(old), replayed: true };
      const [open] = await q.query<{ id: string }>("SELECT id FROM study_classroom_sessions WHERE user_id=$1 AND course_id=$2 AND status IN('active','paused')", [user, input.source.courseId]);
      if (open) {
        const r = await this.row(q, user, open.id);
        // Validate the requested public source too; do not accept an invented release on resume.
        if (!same(r.content_snapshot.source, input.source)) await this.release(input.source);
        return { session: await this.view(q, r), receipt: await this.saveCommand(q, r, input.clientRequestId, "start", digest), replayed: true };
      }
      const release = await this.release(input.source);
      // Deployment readiness must not hide an already committed receipt or
      // prevent resuming the account's existing frozen classroom.
      await hooks.beforeCreate?.();
      const [card] = await q.query<{ id: string; version: number; fields: LearnerFields }>("SELECT id,version,fields FROM study_learners WHERE user_id=$1 FOR SHARE", [user]);
      const learnerId = await ensureLearnerIdentity(q, user), fields = card ? learnerFields.parse(card.fields) : { ...EMPTY_LEARNER_FIELDS };
      if (card) {
        const [saved] = await q.query<{ fields: LearnerFields }>("SELECT fields FROM study_learner_card_versions WHERE learner_id=$1 AND user_id=$2 AND version=$3", [learnerId, user, card.version]);
        if (card.id !== learnerId || !saved || !same(saved.fields, fields)) throw blocked("学习卡版本需要核对。");
      }
      const knowledge = await readOwnedCourseKnowledge(q, user, learnerId);
      const ids = [...new Set(release.manifest.tasks.flatMap(t => t.targets.map(k => k.knowledgeId)))];
      const relatedKnowledge = ids.map(knowledgeId => {
        const entry = knowledge.entries.find(e => e.knowledgeId === knowledgeId);
        return { knowledgeId, status: entry?.status ?? "unknown" as const, assessmentAvailable: !!entry };
      });
      const p: ReviewedSessionPlan = { schemaVersion: REVIEWED_CLASSROOM_VERSION, visibility: "server_private", ownerId: user,
        source: release.source, release: release.manifest, learner: { id: learnerId, cardVersion: card?.version ?? null, fields,
          cardSha256: courseContentHash({ version: card?.version ?? null, fields }) }, knowledge, relatedKnowledge,
        initialDecision: chooseInitialPath(relatedKnowledge), presentation: { density: fields.presentationPreference === "concise" ? "compact" : "one_action", readingSupport: fields.readingSupport } };
      const id = randomUUID();
      await q.query(`INSERT INTO study_classroom_sessions(id,user_id,course_id,course_version,learner_id,learner_card_version,step_ids,content_snapshot,content_sha256,preferences,draft)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, user, p.source.courseId, p.source.version, learnerId, card?.version ?? null,
        json(reviewedStepNames.map(n => `${p.source.courseId}:${n}`)), json(p), courseContentHash(p), json(p.presentation), json({ revision: 0, answer: null })]);
      const r = await this.row(q, user, id);
      await this.event(q, r, "started", { runtime: REVIEWED_CLASSROOM_VERSION, source: p.source, initialDecision: p.initialDecision, learnerCardVersion: p.learner.cardVersion });
      await this.enter(q, r);
      return { session: await this.view(q, r), receipt: await this.saveCommand(q, r, input.clientRequestId, "start", digest), replayed: false };
    }, this.lock(user));
  }
  private async release(source: unknown) {
    try {
      const release = await resolveReviewedMarketSource(source);
      assertApprovedRelease(release);
      if (!same(release.manifest.tasks.map(t => t.id), ["check", "practice", "transfer"])) throw new Error("unsupported_tasks");
      return release;
    } catch { throw new GenerationError("invalid_input", "课程发布版本未通过核验，请重新选择课程。"); }
  }
  async get(user: string, id: string) {
    user = uuid.parse(user); id = uuid.parse(id);
    return this.db.tx(async q => { await requireActiveUser(q, user); return this.view(q, await this.row(q, user, id)); }, this.lock(user));
  }
  /** PA readers share the classroom lock. Call the transaction-local variant
   * from an existing lesson transaction (e.g. immediately after completion). */
  async paEvidence(user: string, id: string) {
    user = uuid.parse(user);
    return this.db.tx(q => this.paEvidenceInTransaction(q, user, id), this.lock(user));
  }

  async paEvidenceInTransaction(q: Transaction, user: string, id: string) {
    user = uuid.parse(user);
    await requireActiveUser(q, user);
    const r = await this.row(q, user, uuid.parse(id));
    if (r.course_id !== "fraction-bottles" || r.course_version !== 1) return null;
    const { events, attempts, deliveries } = await this.facts(q, r);
    return projectPaEvidence(r, events, attempts, deliveries.some(d => d.status === "issued"));
  }

  async list(user: string) {
    user = uuid.parse(user);
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const rows = await q.query<{ id: string }>("SELECT id FROM study_classroom_sessions WHERE user_id=$1 AND content_snapshot->>'schemaVersion'=$2 ORDER BY updated_at DESC,id DESC LIMIT 100", [user, REVIEWED_CLASSROOM_VERSION]);
      const items = [];
      for (const item of rows) {
        const { currentStep, draft, practice, attempts, deliveries, capabilities, ...summary } = await this.view(q, await this.row(q, user, item.id));
        items.push(summary);
      }
      return { items };
    }, this.lock(user));
  }
  async operation(user: string, id: string, key: string) {
    user = uuid.parse(user); id = uuid.parse(id); key = uuid.parse(key);
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const r = await this.row(q, user, id);
      const [c] = await q.query<Command>("SELECT * FROM study_classroom_commands WHERE user_id=$1 AND session_id=$2 AND client_request_id=$3", [user, id, key]);
      if (!c) throw missing();
      return { session: await this.view(q, r), receipt: receipt(c) };
    }, this.lock(user));
  }


  private learningContext(r: Row, facts: { attempts: Attempt[]; deliveries: Delivery[]; events: Event[] }) {
    const fields = r.content_snapshot.learner.fields;
    const independence = (level: unknown) => level === "I" ? "recorded_independent" : level === "P" || level === "E" ? "assisted" : "unknown";
    const originalAttempt = (a: Attempt) => ({ stepId: a.step_id, number: a.number, first: a.number === 1,
      answer: a.response, grade: { status: a.grade.status, checks: a.grade.checks }, helpLevel: a.help_level,
      independence: independence(a.help_level), createdAt: iso(a.created_at) });
    const selected = facts.events.filter(e => e.kind === "practice_selected");
    const recentPractices = selected.slice(-5).map(e => {
      const definition = practiceDefinitionSchema.parse(e.data.definition), id = String(e.data.practiceId);
      const events = facts.events.filter(item => item.data.practiceId === id), submissions = events.filter(item => item.kind === "practice_submitted");
      const submission = (item: Event, index: number) => ({ number: index + 1, first: index === 0, answer: item.data.answer, grade: item.data.grade,
        helpLevel: item.data.helpLevel, independence: independence(item.data.helpLevel), createdAt: iso(item.created_at) });
      return { practiceId: id, direction: definition.direction, task: definition.task,
        presentation: "issued_not_proof_of_learning", closed: events.some(item => item.kind === "practice_closed"),
        firstAttempt: submissions[0] ? submission(submissions[0], 0) : null,
        attempts: submissions.map(submission).slice(-6), submissionCount: submissions.length,
        attemptsTruncated: submissions.length > 6, issuedHelpCount: events.filter(item => item.kind === "practice_help_issued").length,
        acknowledgedHelpCount: events.filter(item => item.kind === "practice_help_acknowledged").length };
    });
    return {
      profile: { source: "frozen_parent_reported_card", cardVersion: r.learner_card_version,
        ageMonths: fields.ageMonths, language: fields.language, readingSupport: fields.readingSupport, responseMode: fields.responseMode,
        sessionMinutes: fields.sessionMinutes, presentationPreference: fields.presentationPreference, learningGoal: fields.learningGoal,
        density: r.content_snapshot.presentation.density },
      knowledge: { state: "frozen_at_classroom_start", sourceDigest: r.content_snapshot.knowledge.sourceDigest,
        entries: r.content_snapshot.relatedKnowledge },
      learningHistory: { originalFirstAttempts: facts.attempts.filter(a => a.number === 1).map(originalAttempt),
        originalAttempts: facts.attempts.slice(-12).map(originalAttempt), originalAttemptsTruncated: facts.attempts.length > 12,
        recentPractices, recentPracticesTruncated: selected.length > 5,
        interpretation: "只有提交才是作答；草稿、打开题目和请求更难都不是掌握证据。I为记录中的独立条件，P/E有帮助，unknown不可当作独立。" },
    };
  }

  /** Current task plus bounded owned evidence; no future answers or private family description. */
  async getAiContext(user: string, id: string) {
    user = uuid.parse(user); id = uuid.parse(id);
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const r = await this.row(q, user, id), view = await this.view(q, r);
      if (r.status !== "active" || !view.currentStep) throw blocked("请先恢复当前课堂，再提问。");
      const current = view.practice ?? view;
      if (current.deliveries.some(d => d.status === "issued")) throw blocked("请先确认当前讲解已经显示，再向 AI 提问。");
      const facts = await this.facts(q, r), learning = this.learningContext(r, facts);
      const originalTask = this.task(r), practiceState = readPractice(facts.events, this.stepId(r));
      const currentFactors = practiceState?.definition.task.factors ?? (originalTask ? [originalTask.wholePortion, originalTask.partPortion] : []);
      const currentSupport = practiceState && practiceState.definition.version !== 1 ? practiceState.definition.proposal.support : "standard";
      const division = r.content_snapshot.release.tasks[0].mathOperation === "divide";
      const body = { runtime: REVIEWED_CLASSROOM_VERSION, sessionId: id, courseId: r.course_id, courseVersion: r.course_version,
        courseTitle: view.title, sessionVersion: r.version, stepId: view.currentStep.id as string,
        practiceId: view.practice?.id ?? null,
        step: view.practice ? { id: view.currentStep.id, name: view.currentStep.name, phase: "tasks", title: view.practice.task.title, task: view.practice.task } : view.currentStep,
        currentAnswers: current.attempts,
        currentDraft: { status: current.draft.answer !== null && current.attempts.length > 0 && !current.capabilities.canSubmit ? "matches_submitted_answer" : "unsubmitted_not_evidence", revision: current.draft.revision, answer: current.draft.answer },
        deliveredHelp: current.deliveries.filter(d => d.status === "acknowledged").map(d => ({ id: d.id, level: d.level, text: d.text, source: d.source })),
        ...learning,
        practiceMathOperation: division ? "divide" : "multiply",
        practiceGeneration: { scope: division ? "fraction_measurement_division" : "fraction_of_fraction", available: ["fraction-garden", "fraction-bottles"].includes(r.course_id) && r.course_version === 1 && ["practice", "transfer"].includes(this.name(r) ?? ""),
          currentDifficulty: currentFactors.length ? practiceDifficulty(currentFactors, currentSupport) : null,
          ...(division && r.step_index >= 3 ? { demonstratedExample: { source: "reviewed_teaching_example", factors: [r.content_snapshot.release.teaching.example.wholePortion, r.content_snapshot.release.teaching.example.partPortion],
            novelPracticeAllowed: false, note: "这组数值的解法与答案已在讲解中展示。不得将同一组总量和每份量（包括等价分数或换物料）当作未见过的新练习或独立掌握证据。" } } : {}),
          constraints: division ? { layers: [2], denominatorMin: 2, denominatorMax: 12, maxCommonDenominator: 12, integerQuotientMin: 2, integerQuotientMax: 12, measurementUnits: ["升", "米", "千克"] }
            : { layers: [2, 3], denominatorMin: 2, denominatorMax: 12, maxGridCells: 96, maxGridDimension: 12 },
          policy: division ? "仅出总量÷每份量=份数的测量除法，两个正真分数使用相同单位，恰好分完且整数商2–12。proposal必须mathOperation:divide、measurementUnit:升/米/千克。factors依次总量和每份量，partLabels依次总量和每份量标签，wholeLabel为物料名。不得把它改成求部分的几分之几的乘法。不要提交答案、HTML或判分；adapt调整情境/支架，请求加难不是掌握证据。"
            : "仅为当前分数课编写结构化参数；不提交答案、HTML或判分。调整情境或支架用adapt；请求更难不代表已经掌握。" },
        policy: "只围绕当前步骤解释。首次错误、订正和未提交草稿必须区分。不要给出本题最终答案、预告后续题、替孩子作答、改判或宣布掌握。一次只给一个思考提示。" };
      return { ...body, sha256: courseContentHash(body) };
    }, this.lock(user));
  }

  async issueExternalExplanation(user: string, id: string, raw: unknown, hooks: {
    beforeIssue?: (q: Transaction) => Promise<void>;
    afterIssue?: (q: Transaction, info: { receipt: ReviewedReceipt; deliveryId: string; sessionVersion: number }) => Promise<void>;
  } = {}) {
    user = uuid.parse(user); id = uuid.parse(id);
    const input = z.object({ clientRequestId: uuid, expectedVersion: z.number().int().positive(), stepId: z.string().min(1).max(120), turnId: uuid, practiceId: uuid.nullable().optional(),
      text: z.string().transform(v => v.replace(/\r\n/g, "\n")).pipe(z.string().min(1).max(6000).refine(v => v.trim().length > 0 && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v))) }).strict().parse(raw);
    const digest = courseContentHash({ runtime: REVIEWED_CLASSROOM_VERSION, action: "model_explanation", id, input });
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      let r = await this.row(q, user, id);
      const old = await this.oldCommand(q, user, input.clientRequestId, digest);
      if (old) { if (old.session_id !== id) throw missing(); return { session: await this.view(q, r), receipt: receipt(old), replayed: true }; }
      if (r.version !== input.expectedVersion || this.stepId(r) !== input.stepId) throw conflict();
      if (r.status !== "active") throw blocked("课堂已暂停或结束，这段解释没有显示。");
      await hooks.beforeIssue?.(q);
      const view = await this.view(q, r), task = this.task(r);
      if ((view.practice?.id ?? null) !== (input.practiceId ?? null)) throw conflict();
      if (view.practice) {
        const state = readPractice((await this.facts(q, r)).events, this.stepId(r))!;
        const deliveryId = await this.issuePracticeHelp(q, r, state, { text: input.text, source: "model", turnId: input.turnId });
        r = await this.update(q, r, {});
        const saved = await this.saveCommand(q, r, input.clientRequestId, "practice_request_help", digest);
        await hooks.afterIssue?.(q, { receipt: saved, deliveryId, sessionVersion: r.version });
        return { session: await this.view(q, r), receipt: saved, replayed: false };
      }
      if (view.deliveries.some(d => d.status === "issued")) throw blocked("请先核对已经发出的解释，再显示新内容。");
      if (view.deliveries.filter(d => d.source === "model").length >= 20) throw blocked("这一步的讲解已经很多，可以先休息一下。");
      const [d] = await q.query<{ id: string }>(`INSERT INTO study_classroom_deliveries(user_id,session_id,step_index,step_id,help_id,level,text,source,external_turn_id)
        VALUES($1,$2,$3,$4,$5,'E',$6,'model',$7) RETURNING id`, [user, id, r.step_index, input.stepId, "model:" + input.turnId, input.text, input.turnId]);
      // Generated prose is conservatively E, even when prompted to provide a light hint.
      await this.event(q, r, "help_issued", { deliveryId: d!.id, level: "E", text: input.text, source: "model", turnId: input.turnId,
        ...(task ? fractionTaskFingerprints(task) : {}) });
      r = await this.update(q, r, {});
      const saved = await this.saveCommand(q, r, input.clientRequestId, "request_help", digest);
      await hooks.afterIssue?.(q, { receipt: saved, deliveryId: d!.id, sessionVersion: r.version });
      return { session: await this.view(q, r), receipt: saved, replayed: false };
    }, this.lock(user));
  }

  async selectPractice(user: string, id: string, raw: unknown) {
    user = uuid.parse(user); id = uuid.parse(id);
    const input = selectPracticeSchema.parse(raw), digest = courseContentHash({ runtime: REVIEWED_CLASSROOM_VERSION, action: "select_practice", id, input });
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      let r = await this.row(q, user, id);
      const old = await this.oldCommand(q, user, input.clientRequestId, digest);
      if (old) {
        if (old.session_id !== id) throw missing();
        return { session: await this.view(q, r), receipt: receipt(old), replayed: true, changed: false, reason: "该换题请求已处理，返回当前课堂。" };
      }
      const view = await this.view(q, r), current = view.practice;
      if (r.version !== input.expectedVersion || this.stepId(r) !== input.stepId || input.practiceId !== (current?.id ?? null) || input.draftRevision !== (current?.draft.revision ?? null)) throw conflict();
      if (r.status !== "active" || !["practice", "transfer"].includes(this.name(r) ?? "")) throw blocked("先进入练习并继续课堂，再调整难度。");
      if (!["fraction-garden", "fraction-bottles"].includes(r.course_id) || r.course_version !== 1) throw blocked("这节课暂时没有其他难度的练习。");
      if ((current ?? view).deliveries.some(d => d.status === "issued")) throw blocked("请先确认当前讲解已显示，再切换题目。");
      if (input.direction === "original" && input.proposal !== undefined) throw new PracticeProposalError([{ path: "proposal", code: "unexpected_proposal", message: "返回原题不需要新题参数。" }]);
      if (!current && input.direction === "original") {
        return { session: view, receipt: await this.saveCommand(q, r, input.clientRequestId, "select_practice", digest), replayed: false, changed: false, reason: "当前已经是原题。" };
      }
      const facts = await this.facts(q, r);
      const selectionContext = { ...this.learningContext(r, facts), stepId: input.stepId, currentPracticeId: current?.id ?? null,
        currentDraft: current?.draft ?? view.draft };
      if (current) await this.event(q, r, "practice_closed", { practiceId: current.id, reason: input.direction === "original" ? "return_original" : "switch_variant", draftRevision: current.draft.revision });
      if (input.direction !== "original") {
        const history = (await this.facts(q, r)).events;
        if (history.filter(e => e.kind === "practice_selected").length >= 30) throw blocked("这次课堂的加练已很多，请先休息一下。");
        const definition = compilePractice(input.proposal, input.direction, r.content_snapshot.release.tasks[0].mathOperation === "divide" ? "divide" : "multiply");
        if (definition.version === 3) {
          const example = r.content_snapshot.release.teaching.example;
          const equalRatio = (a: { numerator: number; denominator: number }, b: { numerator: number; denominator: number }) => a.numerator * b.denominator === b.numerator * a.denominator;
          if (equalRatio(definition.task.factors[0]!, example.wholePortion) && equalRatio(definition.task.factors[1]!, example.partPortion))
            throw new PracticeProposalError([{ path: "proposal.factors", code: "worked_example_reuse", message: "这组总量和每份量已在讲解中演示答案，请换一组新数值；只换物料、单位或等价分数写法不算未见过的新练习。" }]);
          // Keep later static tasks unseen. Do not return their operands, labels,
          // position or answer in a model-visible validation error.
          const reserved = r.content_snapshot.release.tasks.some(task => reviewedStepNames.findIndex(name => name === task.id) > r.step_index
            && equalRatio(definition.task.factors[0]!, task.wholePortion) && equalRatio(definition.task.factors[1]!, task.partPortion));
          if (reserved) throw new PracticeProposalError([{ path: "proposal.factors", code: "reserved_lesson_example", message: "这组参数暂不适合当前加练，请换一组数学参数；只换情境或等价分数写法不能解决这个问题。" }]);
        }
        // The prior state may already have a closure event in this transaction;
        // use the frozen public current projection for difficulty comparison.
        const originalTask = this.task(r)!;
        const previousSupport = current && "presentation" in current.task ? current.task.presentation.mode : "standard";
        validatePracticeChange(definition, { factors: current?.task.factors ?? [originalTask.wholePortion, originalTask.partPortion],
          support: previousSupport, ...(current ? { task: current.task } : {}) }, input.direction);
        await this.event(q, r, "practice_selected", { practiceId: randomUUID(), definition, contentSha256: practiceSource(definition).contentSha256,
          practiceFingerprint: practiceFingerprint(definition), originalVariationFingerprint: practiceOriginalVariationFingerprint(definition), presentation: "issued", selectedAtSessionVersion: r.version,
          learnerCardVersion: r.learner_card_version, selectionContext, selectionContextSha256: courseContentHash(selectionContext) });
      }
      r = await this.update(q, r, {});
      return { session: await this.view(q, r), receipt: await this.saveCommand(q, r, input.clientRequestId, "select_practice", digest), replayed: false, changed: true,
        reason: input.direction === "original" ? "已返回原题，你之前填写和提交的答案都还在。" : "已切换练习，请到左侧课堂作答。原题答案已保留。" };
    }, this.lock(user));
  }

  private async issuePracticeHelp(q: Queryable, r: Row, practice: PracticeState, input: { source: "model"; text: string; turnId: string } | { source: "reviewed_course" }) {
    if (input.source === "model" && practice.deliveries.some(d => d.helpId === `model:${input.turnId}`)) throw new GenerationError("idempotency_conflict", "这段讲解已准备好，请先查看当前讲解。");
    if (practice.deliveries.some(d => d.status === "issued")) throw blocked("请先查看当前讲解，再继续这道练习。");
    const ordinal = input.source === "reviewed_course" ? practice.deliveries.filter(d => d.source === "reviewed_course").length + 1 : null;
    if (ordinal !== null && ordinal > practice.definition.hints.length || input.source === "model" && practice.deliveries.filter(d => d.source === "model").length >= 20) throw blocked("这道练习暂时没有新的讲解，可以先休息或返回原题。");
    const deliveryId = randomUUID();
    await this.event(q, r, "practice_help_issued", { practiceId: practice.id, deliveryId, ordinal, source: input.source,
      level: input.source === "model" ? "E" : "P", text: input.source === "model" ? input.text : practice.definition.hints[ordinal! - 1],
      helpId: input.source === "model" ? `model:${input.turnId}` : `practice:${practice.definition.variantId}:hint:${ordinal}`,
      ...(input.source === "model" ? { turnId: input.turnId } : {}), practiceFingerprint: practiceFingerprint(practice.definition), originalVariationFingerprint: practiceOriginalVariationFingerprint(practice.definition) });
    return deliveryId;
  }

  private async practiceExposure(q: Queryable, r: Row, practice: PracticeState, adultHelp: string): Promise<Attempt["help_level"]> {
    const history = await q.query<Event & { session_id: string }>(`SELECT e.* FROM study_classroom_events e
      JOIN study_classroom_sessions s ON s.id=e.session_id AND s.user_id=e.user_id
      WHERE e.user_id=$1 AND s.learner_id=$2 AND (e.data->>'practiceFingerprint'=$3 OR ($4::text IS NOT NULL AND e.data->>'variationFingerprint'=$4)) ORDER BY e.created_at,e.session_id,e.sequence`, [r.user_id, r.learner_id, practiceFingerprint(practice.definition), practiceOriginalVariationFingerprint(practice.definition)]);
    const delivered = history.filter(e => e.kind === "practice_help_acknowledged" || e.kind === "help_acknowledged");
    const adults = [adultHelp, ...history.filter(e => e.kind === "practice_submitted" || e.kind === "answer_submitted").map(e => e.data.adultHelp ?? "unknown")];
    if (adults.includes("answer") || delivered.some(e => e.data.level === "E")) return "E";
    if (adults.includes("math_hint") || delivered.some(e => e.data.level === "P")) return "P";
    if (adults.includes("unknown") || history.some(e => ["practice_submitted", "answer_submitted", "step_presented"].includes(e.kind) || e.kind === "practice_selected" && e.data.practiceId !== practice.id
      || ["practice_help_issued", "help_issued"].includes(e.kind) && !history.some(a => ["practice_help_acknowledged", "help_acknowledged"].includes(a.kind) && a.data.deliveryId === e.data.deliveryId))) return "unknown";
    return "I";
  }

  private async update(q: Queryable, r: Row, patch: { index?: number; status?: Row["status"]; draft?: Row["draft"] }) {
    const status = patch.status ?? r.status;
    const rows = await q.query(`UPDATE study_classroom_sessions SET version=version+1,status=$4,step_index=$5,draft=$6,
      updated_at=clock_timestamp(),completed_at=CASE WHEN $4='completed' THEN clock_timestamp() ELSE NULL END
      WHERE id=$1 AND user_id=$2 AND version=$3 RETURNING id`, [r.id, r.user_id, r.version, status, patch.index ?? r.step_index, json(patch.draft ?? r.draft)]);
    if (!rows.length) throw conflict();
    return this.row(q, r.user_id, r.id);
  }
  private async exposure(q: Queryable, r: Row, adultHelp: string): Promise<Attempt["help_level"]> {
    const task = this.task(r)!, { taskFingerprint: fingerprint, variationFingerprint } = fractionTaskFingerprints(task);
    const history = await q.query<Event & { session_id: string }>(`SELECT e.* FROM study_classroom_events e
      JOIN study_classroom_sessions s ON s.id=e.session_id AND s.user_id=e.user_id
      WHERE e.user_id=$1 AND s.learner_id=$2 AND (e.data->>'taskFingerprint'=$3 OR e.data->>'originalVariationFingerprint'=$4 OR e.data->>'practiceFingerprint'=$5) ORDER BY e.created_at,e.session_id,e.sequence`, [r.user_id, r.learner_id, fingerprint, variationFingerprint, practiceMathFingerprint([task.wholePortion, task.partPortion], "vegetable", task.mathOperation === "divide" ? "divide" : "multiply")]);
    const delivered = history.filter(e => e.kind === "help_acknowledged" || e.kind === "practice_help_acknowledged");
    const adults = [adultHelp, ...history.filter(e => e.kind === "answer_submitted" || e.kind === "practice_submitted").map(e => e.data.adultHelp ?? "unknown")];
    if (adults.includes("answer") || delivered.some(e => e.data.level === "E")) return "E";
    if (adults.includes("math_hint") || delivered.some(e => e.data.level === "P")) return "P";
    if (adults.includes("unknown") || history.some(e => ["answer_submitted", "practice_submitted", "practice_selected"].includes(e.kind) || e.kind === "step_presented" && e.session_id !== r.id
      || ["help_issued", "practice_help_issued"].includes(e.kind) && !history.some(a => ["help_acknowledged", "practice_help_acknowledged"].includes(a.kind) && a.data.deliveryId === e.data.deliveryId))) return "unknown";
    return "I";
  }

  async act(user: string, id: string, raw: unknown) {
    user = uuid.parse(user); id = uuid.parse(id);
    const input = reviewedActionSchema.parse(raw), digest = courseContentHash({ runtime: REVIEWED_CLASSROOM_VERSION, id, input });
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      let r = await this.row(q, user, id);
      const old = await this.oldCommand(q, user, input.clientRequestId, digest);
      if (old) { if (old.session_id !== id) throw missing(); return { session: await this.view(q, r), receipt: receipt(old), replayed: true }; }
      if (r.version !== input.expectedVersion || this.stepId(r) !== input.stepId) throw conflict();
      if (r.status === "completed" || input.action === "resume" && r.status !== "paused"
        || !["resume", "finish"].includes(input.action) && r.status !== "active") throw blocked("请先恢复课堂，已结束的课堂不能再修改。");
      const view = await this.view(q, r), task = this.task(r);
      if (view.practice && ["save_draft", "submit", "request_help", "ack_help", "next"].includes(input.action)) throw blocked("你正在加练。请先返回原题，再继续原来的练习。");
      if (input.action === "practice_save_draft" || input.action === "practice_submit" || input.action === "practice_request_help" || input.action === "practice_ack_help") {
        const practice = readPractice((await this.facts(q, r)).events, this.stepId(r));
        if (!practice || practice.id !== input.practiceId || practice.draft.revision !== input.draftRevision) throw conflict();
        if (input.action === "practice_save_draft") {
          if (practice.draft.revision >= 2147483646) throw blocked("这道练习已保存了很多次，请先返回原题。");
          await this.event(q, r, "practice_draft_saved", { practiceId: practice.id, draftRevision: practice.draft.revision + 1, answer: input.answer });
        } else if (input.action === "practice_submit") {
          if (!same(practice.draft.answer, input.answer)) throw conflict();
          if (!view.practice!.capabilities.canSubmit) throw blocked("这份答案已提交，或还有一段讲解需要查看。");
          if (practice.attempts.length >= 50) throw blocked("这道练习已尝试了很多次，请先休息一下。");
          const grade = gradePractice(practice.definition, input.answer);
          if (!grade) throw new GenerationError("invalid_input", practice.definition.version === 3 ? "请选择每份量和运算关系，并填写 0–999 的整数份数。" : "请选出参照范围和运算关系；分子填写 0–999 的整数，分母填写 1–999 的整数。");
          const adultHelp = input.adultHelp ?? "unknown", helpLevel = await this.practiceExposure(q, r, practice, adultHelp);
          const { graderVersion, ...publicGrade } = grade;
          await this.event(q, r, "practice_submitted", { practiceId: practice.id, attemptId: randomUUID(), draftRevision: practice.draft.revision,
            answer: input.answer, grade: publicGrade, graderVersion, adultHelp, helpLevel, practiceFingerprint: practiceFingerprint(practice.definition), originalVariationFingerprint: practiceOriginalVariationFingerprint(practice.definition),
            helpSeenBeforeSubmit: practice.deliveries.filter(d => d.status === "acknowledged").map(d => ({ deliveryId: d.id, level: d.level })) });
        } else if (input.action === "practice_request_help") {
          await this.issuePracticeHelp(q, r, practice, { source: "reviewed_course" });
        } else {
          const delivery = practice.deliveries.find(d => d.id === input.deliveryId && d.status === "issued");
          if (!delivery) throw blocked("这段讲解与当前练习不一致，请重新打开当前讲解。");
          await this.event(q, r, "practice_help_acknowledged", { practiceId: practice.id, deliveryId: delivery.id, level: delivery.level,
            ordinal: delivery.ordinal, practiceFingerprint: practiceFingerprint(practice.definition), originalVariationFingerprint: practiceOriginalVariationFingerprint(practice.definition) });
        }
        r = await this.update(q, r, {});
      } else if (input.action === "save_draft") {
        if (!task || input.answer && input.answer.kind !== task.kind) throw new GenerationError("invalid_input", "草稿不属于当前题。");
        if (input.draftRevision !== r.draft.revision) throw conflict();
        // A new save command records an edit, including editing back to the same text.
        // Idempotent retries return their original receipt before this point.
        const draft = { revision: r.draft.revision + 1, answer: input.answer };
        if (draft.revision > 2147483646) throw blocked("草稿版本已达上限，请结束这次课堂。");
        await this.event(q, r, "draft_saved", { draftRevision: draft.revision });
        r = await this.update(q, r, { draft });
      } else if (input.action === "submit") {
        if (!task || input.answer.kind !== task.kind) throw new GenerationError("invalid_input", "作答不属于当前题。");
        if (input.draftRevision !== r.draft.revision || !same(input.answer, r.draft.answer)) throw conflict();
        if (!view.capabilities.canSubmit) throw blocked("本版答案已经提交，或有尚未确认显示的提示。");
        const grade = gradeFractionTask(task, input.answer);
        if (!grade.recordAttempt) throw new GenerationError("invalid_input", grade.feedback);
        if (view.attempts.length >= 50) throw new GenerationError("quota_exceeded", "本题尝试已很多，可以先结束休息。");
        const adultHelp = input.adultHelp ?? "unknown", helpLevel = await this.exposure(q, r, adultHelp);
        const [a] = await q.query<{ id: string }>(`INSERT INTO study_classroom_attempts(user_id,session_id,step_index,step_id,number,response,grade,help_level)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [user, id, r.step_index, input.stepId, view.attempts.length + 1, json(grade.answer), json(grade), helpLevel]);
        await this.event(q, r, "answer_submitted", { attemptId: a!.id, draftRevision: r.draft.revision, number: view.attempts.length + 1,
          evidenceVersion: REVIEWED_CLASSROOM_VERSION, ...fractionTaskFingerprints(task), helpLevel, adultHelp,
          helpSeenBeforeSubmit: view.deliveries.filter(d => d.status === "acknowledged").map(d => ({ deliveryId: d.id, ordinal: d.ordinal, level: d.level })) });
        r = await this.update(q, r, {});
      } else if (input.action === "request_help") {
        if (!task || !view.capabilities.canRequestHelp) throw blocked("当前没有新的可用提示，请先核对已经显示的内容。");
        const hint = task.hints[view.deliveries.filter(d => d.source === "reviewed_course").length]!;
        const helpId = `reviewed:${task.id}:hint:${hint.ordinal}`;
        const [d] = await q.query<{ id: string }>(`INSERT INTO study_classroom_deliveries(user_id,session_id,step_index,step_id,help_id,level,text)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [user, id, r.step_index, input.stepId, helpId, hint.evidenceLevel, hint.text]);
        await this.event(q, r, "help_issued", { deliveryId: d!.id, ordinal: hint.ordinal, level: hint.evidenceLevel, text: hint.text, ...fractionTaskFingerprints(task) });
        r = await this.update(q, r, {});
      } else if (input.action === "ack_help") {
        const d = view.deliveries.find(d => d.id === input.deliveryId && d.status === "issued");
        if (!d) throw blocked("提示不属于当前待显示内容。");
        await q.query("UPDATE study_classroom_deliveries SET status='acknowledged',acknowledged_at=clock_timestamp() WHERE id=$1 AND user_id=$2", [d.id, user]);
        await this.event(q, r, "help_acknowledged", { deliveryId: d.id, ordinal: d.ordinal, level: d.level, ...(task ? fractionTaskFingerprints(task) : {}) });
        r = await this.update(q, r, {});
      } else if (input.action === "pause" || input.action === "resume") {
        await this.event(q, r, input.action === "pause" ? "paused" : "resumed", { draftRevision: r.draft.revision });
        r = await this.update(q, r, { status: input.action === "pause" ? "paused" : "active" });
      } else if (input.action === "finish") {
        if (view.practice) await this.event(q, r, "practice_closed", { practiceId: view.practice.id, reason: "finished", draftRevision: view.practice.draft.revision });
        await this.event(q, r, "finished_by_child", { fromStepId: input.stepId, draft: r.draft,
          pendingHelp: view.deliveries.some(d => d.status === "issued"), assessed: false });
        // Bounded six-step transaction preserves the existing +1 DB transition guard.
        // No enter/attempt events are fabricated for the unvisited steps.
        while (r.step_index < r.step_ids.length) r = await this.update(q, r, { index: r.step_index + 1,
          status: r.step_index + 1 === r.step_ids.length ? "completed" : r.status, draft: { revision: 0, answer: null } });
        await this.event(q, r, "completed", { reason: "child_finished", masteryClaim: false });
      } else {
        if (!view.capabilities.canNext) throw blocked("请先提交当前版本的答案，并确认提示已经显示。");
        if (this.name(r) === "check") {
          const decision = chooseDiagnosticPath(r.content_snapshot.initialDecision, view.attempts.map(a => ({ correct: a.grade.status === "correct", helpLevel: a.helpLevel })), view.deliveries.some(d => d.status === "acknowledged"));
          await this.event(q, r, "path_selected", { decision, attemptIds: view.attempts.map(a => a.id), source: "frozen_knowledge_and_diagnosis" });
        }
        await this.event(q, r, "step_advanced", {});
        const index = r.step_index + 1;
        r = await this.update(q, r, { index, status: index === r.step_ids.length ? "completed" : "active", draft: { revision: 0, answer: null } });
        if (r.status !== "completed") await this.enter(q, r);
        else await this.event(q, r, "completed", { reason: "reached_report", masteryClaim: false });
      }
      return { session: await this.view(q, r), receipt: await this.saveCommand(q, r, input.clientRequestId, input.action, digest), replayed: false };
    }, this.lock(user));
  }
}

export type ReviewedClassroomView = Awaited<ReturnType<ReviewedMarketClassroomService["get"]>>;
export type ReviewedClassroomResult = Omit<Awaited<ReturnType<ReviewedMarketClassroomService["act"]>>, "replayed"> & { replayed?: boolean };
