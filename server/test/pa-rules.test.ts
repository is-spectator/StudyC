import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { listReviewedMarketCourses } from "../src/market-courses/catalogue.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import {
  decidePaClassroom, paDecisionSchema, paEvidenceSchema, paFeatures, PA_TRANSFER_STEP,
} from "../src/pa/rules.js";

type Session = Awaited<ReturnType<ReviewedMarketClassroomService["get"]>>;
let db: Db, service: ReviewedMarketClassroomService, user: string;
let courses: Awaited<ReturnType<typeof listReviewedMarketCourses>>;
beforeAll(async () => {
  db = await openTestDb();
  service = new ReviewedMarketClassroomService(db);
  courses = await listReviewedMarketCourses();
}, 30000);
beforeEach(async () => {
  user = (await db.query<{ id: string }>("INSERT INTO users DEFAULT VALUES RETURNING id"))[0]!.id;
});
afterAll(async () => { await db.close(); });

async function start(id = "fraction-bottles") {
  const { kind, releaseId, version, contentSha256 } = courses.find(c => c.id === id)!;
  return (await service.start(user, { clientRequestId: randomUUID(), source: { kind, courseId: id, releaseId, version, contentSha256 } })).session;
}
const base = (s: Session) => ({ clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id });
const act = async (s: Session, action: string, extra: Record<string, unknown> = {}) =>
  (await service.act(user, s.id, { ...base(s), action, ...extra })).session;
const formula = (operation: string, numerator: string) => ({ kind: "formula_fraction", operation, numerator, denominator: "1" });
async function submit(s: Session, answer: unknown, adultHelp = "none") {
  s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer });
  return act(s, "submit", { draftRevision: s.draft.revision, answer, adultHelp });
}
// Follow reviewed-division-classroom.test.ts through the real six-step service.
async function transfer() {
  let s = await act(await start(), "next");
  s = await submit(s, { kind: "reference_choice", choiceId: "base" });
  s = await act(await act(s, "next"), "next");
  s = await submit(s, { kind: "area_fraction", figureId: "A", numerator: "4", denominator: "1" });
  return act(s, "next");
}
const evidence = async (s: Session) => paEvidenceSchema.parse(await service.paEvidence(user, s.id));
const decision = async (s: Session) => decidePaClassroom(await evidence(s));
const finishNormally = async (s: Session) => act(await act(s, "next"), "next");

it("keeps all features opt-in and independently configurable", () => {
  const disabled = { today: false, lesson: false, followup: false, homeTest: false };
  expect(paFeatures({})).toEqual(disabled);
  expect(paFeatures({ PA_TODAY: "1", PA_LESSON: "yes", PA_FOLLOWUP: "True" })).toEqual(disabled);
  expect(paFeatures({ PA_LESSON: "true" })).toEqual({ ...disabled, lesson: true });
  expect(paFeatures({ PA_TODAY: "true", PA_FOLLOWUP: "true", PA_HOME_TEST: "true" }))
    .toEqual({ today: true, lesson: false, followup: true, homeTest: true });
});

it("uses only the latest submitted checks for help, never a draft or dynamic exercise", async () => {
  let s = await transfer();
  expect(await decision(s)).toMatchObject({ reasonCode: "no_submission", evidenceId: null });
  const empty = formula("divide", "");
  s = await act(s, "save_draft", { draftRevision: 0, answer: empty });
  await expect(act(s, "submit", { draftRevision: 1, answer: empty })).rejects.toMatchObject({ code: "invalid_input" });
  expect((await evidence(s)).transfer.attempts).toHaveLength(0);
  s = await submit(s, formula("multiply", "6"));
  expect(await decision(s)).toMatchObject({ action: "unit_strip", evidenceId: s.attempts[0]!.id });
  s = await submit(s, formula("add", "3"));
  expect(await decision(s)).toMatchObject({ action: "unit_strip", evidenceId: s.attempts[1]!.id });
  s = await submit(s, formula("divide", "3"));
  s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer: formula("divide", "6") });
  expect(await decision(s)).toMatchObject({ action: "offer_lesson", evidenceId: s.attempts[2]!.id, needsReview: false });
  s = await act(s, "pause");
  expect(await decision(s)).toMatchObject({ reasonCode: "paused" });
  s = await act(s, "resume");
  const proposal = { version: 1, mathOperation: "divide", measurementUnit: "升", wholeLabel: "果汁",
    partLabels: ["果汁总量", "每瓶容量"], factors: [{ numerator: 5, denominator: 6 }, { numerator: 1, denominator: 12 }],
    focus: "reference", support: "standard", reason: "换个情境，检查每份量。" };
  s = (await service.selectPractice(user, s.id, { ...base(s), direction: "adapt", practiceId: null, draftRevision: null, proposal })).session;
  const practiceId = s.practice!.id, answer = { kind: "nested_fraction", referenceId: "vegetable", operation: "divide", numerator: "10", denominator: "1" };
  s = await act(s, "practice_save_draft", { practiceId, draftRevision: 0, answer });
  s = await act(s, "practice_submit", { practiceId, draftRevision: 1, answer, adultHelp: "none" });
  expect(await decision(s)).toMatchObject({ reasonCode: "practice_active" });
  s = (await service.selectPractice(user, s.id, { ...base(s), direction: "original", practiceId, draftRevision: 1 })).session;
  expect((await evidence(s)).transfer.attempts).toHaveLength(3);
  expect(await decision(s)).toMatchObject({ action: "offer_lesson", evidenceId: s.attempts[2]!.id });
  s = await act(s, "request_help");
  expect(await decision(s)).toMatchObject({ reasonCode: "pending_help" });
});

it("keeps both transfer attempts, verifies the original event order and freezes a redacted v1 fixture", async () => {
  let s = await submit(await transfer(), formula("divide", "3"));
  const firstId = s.attempts[0]!.id;
  expect(await decision(s)).toMatchObject({ action: "offer_lesson", evidenceId: firstId });
  s = await submit(s, formula("divide", "6"), "answer");
  expect(await decision(s)).toMatchObject({ action: "continue", evidenceId: s.attempts[1]!.id });
  s = await act(s, "next");
  expect(await decision(s)).toMatchObject({ needsReview: false, reasonCode: "in_progress" });
  s = await act(s, "next");
  const e = await evidence(s);
  expect(decidePaClassroom(e)).toMatchObject({ evidenceId: firstId, reasonCode: "first_incorrect", needsReview: true, pilotCandidate: true });
  expect(e.transfer.attempts.map(a => a.helpLevel)).toEqual(["I", "E"]);
  expect(await db.tx(q => service.paEvidenceInTransaction(q, user, s.id), `studyc:lessons:${user}`)).toEqual(e);
  expect(await service.get(user, s.id)).toEqual(s);
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const redacted = paEvidenceSchema.parse({
    ...e, userId: id(1), learnerId: id(2), sessionId: id(3), completedAt: "2026-12-23T04:00:00.000Z",
    transfer: { ...e.transfer, attempts: e.transfer.attempts.map((a, i) => ({ ...a, attemptId: id(i + 4) })) },
  });
  const sample = { evidence: redacted, decision: decidePaClassroom(redacted) };
  await expect(JSON.stringify(sample, null, 2) + "\n").toMatchFileSnapshot("./fixtures/pa-bottles-v1.json");
});

it.each([
  ["none", "I", "independent_correct", false, false],
  ["access_only", "I", "independent_correct", false, false],
  ["math_hint", "P", "assisted_correct", true, true],
  ["answer", "E", "assisted_correct", true, true],
  ["unknown", "unknown", "help_unknown", true, false],
] as const)("separates review from trial eligibility for a correct first answer with %s", async (adult, level, reasonCode, needsReview, pilotCandidate) => {
  const done = await finishNormally(await submit(await transfer(), formula("divide", "6"), adult));
  const e = await evidence(done);
  expect(e.transfer.attempts[0]).toMatchObject({ helpLevel: level, adultHelp: adult });
  expect(decidePaClassroom(e)).toMatchObject({ reasonCode, needsReview, pilotCandidate });
});

it("counts the first error with unknown help separately from a correct first answer of unknown independence", async () => {
  let s = await submit(await transfer(), formula("divide", "3"), "unknown");
  s = await finishNormally(await submit(s, formula("divide", "6")));
  expect(await decision(s)).toMatchObject({ pilotCandidate: true, reasonCode: "first_incorrect" });
});

it("keeps the first independent result even after help and a later resubmission", async () => {
  let s = await submit(await transfer(), formula("divide", "6"));
  s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer: formula("divide", "7") });
  expect(s.capabilities.canNext).toBe(false);
  expect(await decision(s)).toMatchObject({ reasonCode: "draft_changed" });
  s = await act(s, "request_help");
  s = await act(s, "ack_help", { deliveryId: s.deliveries[0]!.id });
  s = await finishNormally(await submit(s, formula("divide", "6")));
  const e = await evidence(s);
  expect(e.transfer.attempts.map(a => a.helpLevel)).toEqual(["I", "P"]);
  expect(decidePaClassroom(e)).toMatchObject({ needsReview: false, reasonCode: "independent_correct" });
});

it("never schedules an early exit even with a corrected transfer answer and a visible report", async () => {
  let s = await submit(await transfer(), formula("multiply", "6"));
  s = await submit(s, formula("divide", "6"));
  s = await act(await act(s, "next"), "finish");
  expect(s.status).toBe("completed");
  expect(await decision(s)).toMatchObject({ reasonCode: "child_finished", needsReview: false, pilotCandidate: false });
});

it("rejects foreign users, inactive users, legacy records and other courses", async () => {
  const s = await start(), garden = await start("fraction-garden");
  expect(await service.paEvidence(user, garden.id)).toBeNull();
  expect(await decision(s)).toMatchObject({ reasonCode: "in_progress" });
  await expect(service.paEvidence(randomUUID(), s.id)).rejects.toMatchObject({ code: "unauthorized" });
  const other = (await db.query<{ id: string }>("INSERT INTO users DEFAULT VALUES RETURNING id"))[0]!.id;
  await expect(service.paEvidence(other, s.id)).rejects.toMatchObject({ code: "not_found" });
  // A historical, unreviewed runtime cannot be claimed as a PA source, even with a matching title.
  const [legacy] = await db.query<{ id: string }>(`INSERT INTO study_classroom_sessions
    (user_id, learner_id, course_id, course_version, status, step_index, step_ids, content_snapshot, content_sha256, preferences, completed_at)
    VALUES ($1, $2, 'fraction-bottles', 1, 'completed', 1, '["fraction-bottles:report"]', '{}', repeat('0', 64), '{}', now()) RETURNING id`,
  [user, s.learnerId]);
  await expect(service.paEvidence(user, legacy!.id)).rejects.toMatchObject({ code: "not_found" });
});

it("does not promote a correction when an event disappears or a join is incomplete", async () => {
  const s = await finishNormally(await submit(await submit(await transfer(), formula("multiply", "6")), formula("divide", "6")));
  expect(await decision(s)).toMatchObject({ pilotCandidate: true });
  await db.query("DELETE FROM study_classroom_attempts WHERE session_id=$1 AND step_id=$2 AND number=1", [s.id, PA_TRANSFER_STEP]);
  expect(await service.paEvidence(user, s.id)).toBeNull();
  await db.query("DELETE FROM study_classroom_events WHERE session_id=$1 AND step_id=$2 AND kind='answer_submitted' AND data->>'number'='1'", [s.id, PA_TRANSFER_STEP]);
  expect(await service.paEvidence(user, s.id)).toBeNull();
});

it("rejects malformed v1 samples and a missing terminal event", async () => {
  const s = await finishNormally(await submit(await transfer(), formula("divide", "6")));
  const e = await evidence(s), d = decidePaClassroom(e);
  for (const patch of [{ answer: "6" }, { courseVersion: 2 }, { schemaVersion: "legacy" }, { status: "paused" },
    { transfer: { ...e.transfer, attempts: [] } }, { transfer: { ...e.transfer, attempts: [...e.transfer.attempts, ...e.transfer.attempts] } }])
    expect(paEvidenceSchema.safeParse({ ...e, ...patch }).success).toBe(false);
  for (const patch of [{ score: 1 }, { pilotCandidate: true }, { reasonCode: "first_incorrect" }, { evidenceId: null }])
    expect(paDecisionSchema.safeParse({ ...d, ...patch }).success).toBe(false);
  await db.query("DELETE FROM study_classroom_events WHERE session_id=$1 AND kind='completed'", [s.id]);
  expect(await service.paEvidence(user, s.id)).toBeNull();
});
