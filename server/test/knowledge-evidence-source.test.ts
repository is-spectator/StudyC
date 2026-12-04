import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db, Queryable } from "../src/db/db.js";
import { CourseService } from "../src/services/courses.js";
import { readKnowledgeEvidence } from "../src/services/knowledge-evidence-source.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { LessonPreparationService } from "../src/services/lesson-preparations.js";
import { createStudySet } from "../src/services/study-data.js";
import { classifyKnowledgeEvidence } from "../src/teaching/knowledge-evidence.js";
import { EMPTY_LESSON_DRAFT, type LessonDraft, type LessonSessionView } from "../src/teaching/lesson-session-contracts.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import { openTestDb } from "./database.js";

const answer = (fields: Partial<LessonDraft> = {}): LessonDraft => ({ ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", ...fields });
describe("KS-002 trusted segment classroom evidence replay", () => {
  let db: Db, user: string, other: string, set: string, learner: string, lesson: LessonSessionService, session: LessonSessionView;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "知识状态测试课" })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    const courseService = new CourseService(db);
    const course = (await courseService.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courseService.confirm(user, set, course.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    lesson = new LessonSessionService(db);
    session = (await lesson.start(user, set, course.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).session;
    learner = session.learnerId;
  }, 30000);
  afterEach(async () => db.close());
  async function act(action: string, fields: Record<string, unknown> = {}) {
    session = (await lesson.act(user, set, session.id, { clientRequestId: randomUUID(), expectedVersion: session.version, stepId: session.currentStep!.id, action, ...fields })).session;
  }
  async function reach(id: string) {
    while (session.currentStep!.id !== id) await act("skip", { draft: null });
  }
  // Corrupted fixtures are supplied at the reader boundary. Production's
  // append-only trigger remains enabled throughout these tests.
  function changed(change: (row: Record<string, any>) => void, eventsChange?: (events: Record<string, any>[]) => Record<string, any>[]): Queryable {
    return { async query<T>(sql: string, params?: unknown[]) {
      let rows = structuredClone(await db.query<Record<string, any>>(sql, params));
      if (sql.includes("SELECT a.*")) rows.forEach(change);
      else if (eventsChange && sql.includes("SELECT e.*")) rows = eventsChange(rows);
      return rows as T[];
    } };
  }

  it("replays real owned responses deterministically without rewriting source grading or exposing another learner", async () => {
    expect((await readKnowledgeEvidence(db, user, learner)).evidence).toEqual([]);
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!), total: 3, adultHelp: "access_only" }) });
    await act("next");
    await act("submit", { answer: answer({ endpointIds: ["E", "G"], betweenIds: ["F"] }) });
    const before = await db.query("SELECT * FROM study_lesson_attempts ORDER BY id");
    const first = await readKnowledgeEvidence(db, user, learner), replay = await readKnowledgeEvidence(db, user, learner);
    expect(first).toEqual(replay);
    expect(first.excludedAttempts).toBe(0);
    expect(first.evidence).toHaveLength(9);
    expect(first.evidence.every(e => e.userId === user && e.learnerId === learner && e.grader === "segment-rules.v1")).toBe(true);
    expect(first.evidence.filter(e => e.check === "coverage").map(classifyKnowledgeEvidence)).toMatchObject([{ independent: true, outcome: "correct" }]);
    expect(first.evidence.filter(e => e.check === "endpoints").map(classifyKnowledgeEvidence)).toMatchObject([{ independent: true, outcome: "correct" }]);
    expect(await db.query("SELECT * FROM study_lesson_attempts ORDER BY id")).toEqual(before);
    expect((await readKnowledgeEvidence(db, other, learner)).evidence).toEqual([]);
    expect((await readKnowledgeEvidence(db, user, randomUUID())).evidence).toEqual([]);
  });

  it("re-evaluates raw responses instead of trusting unknown historical checks", async () => {
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!) }) });
    const first = await readKnowledgeEvidence(db, user, learner);
    const changedChecks = await readKnowledgeEvidence(changed(row => { row.checks = { coverage: "incomplete", validity: "invalid" }; }), user, learner);
    expect(changedChecks.evidence).toEqual(first.evidence);
    expect(changedChecks.sourceDigest).not.toBe(first.sourceDigest);
    expect(changedChecks.excludedAttempts).toBe(0);
  });

  it("preserves wrong first answers and helped corrections as distinct attempts", async () => {
    await act("submit", { answer: answer({ pairs: [{ from: "A", to: "B" }], total: 1 }) });
    await act("request_help");
    await act("ack_help", { deliveryId: session.delivery!.deliveryId });
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!), total: 3 }) });
    const result = await readKnowledgeEvidence(db, user, learner);
    expect(result.excludedAttempts).toBe(0);
    const coverage = result.evidence.filter(e => e.check === "coverage");
    expect(coverage.map(e => e.source.attemptNumber)).toEqual([1, 2]);
    expect(coverage.map(classifyKnowledgeEvidence)).toMatchObject([{ outcome: "incorrect", independent: true }, { outcome: "correct", independent: false }]);
  });

  it("reconstructs help lower bounds when a historical snapshot understates acknowledged hints", async () => {
    await act("request_help");
    await act("ack_help", { deliveryId: session.delivery!.deliveryId });
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!) }) });
    const result = await readKnowledgeEvidence(changed(row => { row.help_snapshot.independence = "I"; row.help_snapshot.acknowledgedLevel = "I"; }), user, learner);
    expect(result.excludedAttempts).toBe(0);
    expect(classifyKnowledgeEvidence(result.evidence.find(e => e.check === "coverage")!)).toMatchObject({ independent: false, helpLevel: "P" });
  });

  it("does not grant effective-pair evidence for an empty final list, even after real add/remove actions", async () => {
    await act("submit", { answer: answer({ pairs: [], pairEvents: [{ kind: "add", from: "A", to: "B" }, { kind: "remove", from: "A", to: "B" }] }) });
    const result = await readKnowledgeEvidence(db, user, learner), validity = result.evidence.find(e => e.check === "validity")!;
    expect(validity.source.submittedPairCount).toBe(0);
    expect(validity.checks.validity).toBe("valid");
    expect(classifyKnowledgeEvidence(validity)).toMatchObject({ outcome: "unobserved", observed: false, independent: false });
  });

  it("requires an owned presentation/submission context and keeps good records when another record is incomplete", async () => {
    await act("submit", { answer: answer({ total: 3 }) });
    await act("next");
    await act("submit", { answer: answer({ endpointIds: ["E", "G"] }) });
    const result = await readKnowledgeEvidence(changed(() => {}, rows => rows.filter(e => !(e.kind === "answer_submitted" && e.question_id === "D01"))), user, learner);
    expect(result.excludedAttempts).toBe(1);
    expect(result.evidence).toHaveLength(2);
    expect(result.evidence.every(e => e.source.questionId === "D02")).toBe(true);
    const missingHelp = await readKnowledgeEvidence(changed(row => { if (row.question_id === "D02") row.help_snapshot = {}; }), user, learner);
    expect(missingHelp.excludedAttempts).toBe(1);
    expect(missingHelp.evidence.every(e => e.source.questionId === "D01")).toBe(true);
  });

  it("excludes mismatched snapshots, fingerprints, step identities and unregistered mathematical changes", async () => {
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!) }) });
    const alterations = [
      (r: Record<string, any>) => { r.content_sha256 = "a".repeat(64); },
      (r: Record<string, any>) => { r.pack_sha256 = "a".repeat(64); },
      (r: Record<string, any>) => { r.version_sha256 = "a".repeat(64); },
      (r: Record<string, any>) => { r.question_fingerprint = "a".repeat(64); },
      (r: Record<string, any>) => { r.graph_fingerprint = "a".repeat(64); },
      (r: Record<string, any>) => { r.mainline[0] = "D02"; },
      (r: Record<string, any>) => { r.response.untrusted = true; },
      (r: Record<string, any>) => { r.content_snapshot.questions[0].student.graph.positions[0].label = "changed"; r.content_sha256 = courseContentHash(r.content_snapshot); },
    ];
    for (const alter of alterations) {
      const result = await readKnowledgeEvidence(changed(alter), user, learner);
      expect(result.excludedAttempts).toBe(1);
      expect(result.evidence).toEqual([]);
    }
  });

  it("rejects separately hash-valid standard session and course-version snapshots that are not the same frozen version", async () => {
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!) }) });
    const result = await readKnowledgeEvidence(changed(row => {
      row.version_content.title = "另一个内容快照";
      row.version_sha256 = courseContentHash(row.version_content);
    }), user, learner);
    expect(result.excludedAttempts).toBe(1);
    expect(result.evidence).toEqual([]);
  });

  it("retains actual context for the reflection without turning an explanation into a scored new task", async () => {
    await reach("I01");
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!), total: 15 }) });
    await act("next");
    await act("submit", { answer: answer({ text: "先固定一个起点，再往后找另一个点。" }) });
    const result = await readKnowledgeEvidence(db, user, learner);
    expect(result.excludedAttempts).toBe(0);
    const reflection = result.evidence.find(e => e.source.questionId === "I03")!;
    expect(reflection.source.contextQuestionId).toBe("I01");
    expect(reflection.source.graphFingerprint).toBe(result.evidence.find(e => e.source.questionId === "I01")!.source.graphFingerprint);
    expect(classifyKnowledgeEvidence(reflection)).toMatchObject({ observed: false, independent: false, outcome: "ungraded" });
  });

  it("accepts audited adaptive short-clause packs and preserves their actual help exposure", async () => {
    const preparations = new LessonPreparationService(db);
    const created = await preparations.create(user, set, { clientRequestId: randomUUID(), expectedLearnerVersion: 1,
      settings: { adultAvailability: "present", sessionMinutes: 15, diagnosticMode: "skip", presentationPreference: "show_first", expressionPreference: "point" } });
    const built = await preparations.build(user, set, created.preparation.id, { clientRequestId: randomUUID(), expectedVersion: created.preparation.version });
    await new CourseService(db).confirm(user, set, built.course.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    session = (await lesson.start(user, set, built.course.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1, adultAvailability: "present" })).session;
    expect(session.currentStep?.id).toBe("G02");
    expect(session.currentStep?.presentation?.density).toBe("one_action");
    await act("ack_help", { deliveryId: session.delivery!.deliveryId });
    await act("submit", { answer: answer({ pairs: enumerateSegments(session.currentStep!.graph!) }) });
    const result = await readKnowledgeEvidence(db, user, learner);
    expect(result.excludedAttempts).toBe(0);
    expect(result.evidence).toHaveLength(7);
    expect(classifyKnowledgeEvidence(result.evidence.find(e => e.check === "coverage")!)).toMatchObject({ independent: false, helpLevel: "E", outcome: "correct" });
    const alteredVersion = await readKnowledgeEvidence(changed(row => {
      row.version_content.questions.find((q: any) => q.student.id === "G02").student.graph.orientation = "vertical";
      row.version_sha256 = courseContentHash(row.version_content);
    }), user, learner);
    expect(alteredVersion.excludedAttempts).toBe(1);
    expect(alteredVersion.evidence).toEqual([]);
  });
});
