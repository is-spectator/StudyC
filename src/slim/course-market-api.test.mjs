import test from "node:test";
import assert from "node:assert/strict";
import { createCourseMarketApi, parseMarketCourse, parseClassroomSession, parseClassroomStep, validClassroomAction, validClassroomStart, validCourseAnswer } from "./course-market-api.ts";
import { answerFitsStep, courseHelpChunks, reconcileClassroomAnswer } from "./course-market-interaction.ts";
import { cmIds, cmDate, cmCourse, cmSession, cmStep, cmReceipt } from "./course-market-fixtures.mjs";

test("a stable child identity does not require parent profile facts, while an orphan profile version is rejected", () => {
  const session = {...cmSession(), learnerId: cmIds.other, learnerCardVersion: null};
  const parsed = parseClassroomSession(session);
  assert.equal(parsed.learnerId, cmIds.other);
  assert.equal(parsed.learnerCardVersion, null);
  assert.equal(parseClassroomSession({...session, learnerId:null}).learnerId, null, "legacy unattributed sessions remain readable");
  assert.throws(() => parseClassroomSession({...session, learnerId:null, learnerCardVersion:1}));
});

test("public market/detail and student projection reject private answers or future steps", () => {
  assert.equal(parseMarketCourse(cmCourse()).title, "比一比谁多");
  const detail = { ...cmCourse(), objectives: ["分辨多和少"], prerequisites: ["愿意点选"], selfLearningBoundary: "需要时请家长帮助操作", stepPreviews: [{ id: "compare-quantities-v1:try", title: "试一试", phase: "practice" }] };
  assert.equal(parseMarketCourse(detail, true).objectives.length, 1);
  for (const extra of [{ rule: { correctChoiceId: "left" } }, { help: { E: "答案" } }, { correctAnswer: "left" }]) assert.throws(() => parseClassroomStep({ ...cmStep(), ...extra }, detail.id), /不完整/);
  assert.throws(() => parseClassroomSession({ ...cmSession(), futureSteps: [cmStep()] }), /不完整/);
  assert.throws(() => parseMarketCourse({ ...detail, steps: [cmStep()] }, true), /不完整/);
});
test("only safe visual objects and selectable IDs in current graph are accepted", () => {
  const step = cmStep(); step.interaction = { kind: "selection", prompt: "选一选", selectableIds: ["r1"] }; assert.equal(parseClassroomStep(step, "compare-quantities-v1").interaction.kind, "selection");
  assert.throws(() => parseClassroomStep({ ...step, interaction: { ...step.interaction, selectableIds: ["future-object"] } }, "compare-quantities-v1"));
  step.visual.groups[0].objects.push({ ...step.visual.groups[0].objects[0] }); assert.throws(() => parseClassroomStep(step, "compare-quantities-v1"));
});
test("strict answer/action validators preserve zero, incomplete allocations, and explicit empty selection", () => {
  for (const answer of [{ kind: "number", value: 0 }, { kind: "allocation", left: 0, right: 0 }, { kind: "selection", objectIds: [] }, { kind: "choice", choiceId: "left" }]) assert.equal(validCourseAnswer(answer), true);
  for (const answer of [{ kind: "number", value: "0" }, { kind: "number", value: NaN }, { kind: "selection", objectIds: ["x", "x"] }, { kind: "choice", choiceId: "left", correct: true }]) assert.equal(validCourseAnswer(answer), false);
  const base = { clientRequestId: cmIds.request, expectedVersion: 1, stepId: cmStep().id };
  assert.equal(validClassroomAction({ ...base, action: "pause", draft: null }), true);
  assert.equal(validClassroomAction({ ...base, action: "ack_help", deliveryId: cmIds.delivery }), true);
  assert.equal(validClassroomAction({ ...base, action: "next", draft: null }), false);
  assert.equal(validClassroomAction({ ...base, action: "submit", answer: { kind: "number", value: 0 }, userId: cmIds.user }), false);
  assert.equal(validClassroomStart({ clientRequestId: cmIds.request, courseId: "compare-quantities-v1" }), true);
  assert.equal(validClassroomStart({ clientRequestId: cmIds.request, courseId: "../x" }), false);
});
test("step controls validate interaction constraints without knowing the correct answer", () => {
  const step = cmStep(); assert.equal(answerFitsStep(step, { kind: "choice", choiceId: "right" }), true); assert.equal(answerFitsStep(step, { kind: "choice", choiceId: "unrelated" }), false); assert.equal(answerFitsStep(step, null), false);
  step.interaction = { kind: "number", prompt: "填数", min: 0, max: 5 }; assert.equal(answerFitsStep(step, { kind: "number", value: 0 }), true); assert.equal(answerFitsStep(step, { kind: "number", value: 6 }), false);
  step.interaction = { kind: "allocation", prompt: "分一分", total: 5, leftLabel: "左边", rightLabel: "右边" }; assert.equal(answerFitsStep(step, { kind: "allocation", left: 1, right: 2 }), true); assert.equal(answerFitsStep(step, { kind: "allocation", left: 3, right: 3 }), false);
});
test("first attempts and later corrections stay separate; issued help is not acknowledged", () => {
  const v = cmSession(); v.delivery = { id: cmIds.delivery, helpId: `${v.currentStep.id}:P`, level: "P", text: "先配一配。", status: "issued", source: "reviewed_course", createdAt: cmDate }; v.capabilities.canSubmit = false;
  const parsed = parseClassroomSession(v, cmIds.session); assert.equal(parsed.delivery.status, "issued"); assert.equal(parsed.attempts.length, 0); assert.equal(parsed.capabilities.canSubmit, false);
  const grade = { status: "incorrect", checks: { response: "incorrect" }, feedback: "再看看", misconception: "quantity_comparison", remediationId: null, advanceAllowed: false };
  v.attempts = [{ id: cmIds.attempt, stepId: v.currentStep.id, number: 1, first: true, answer: { kind: "choice", choiceId: "right" }, grade, helpLevel: "I", createdAt: cmDate }, { id: cmIds.request, stepId: v.currentStep.id, number: 2, first: false, answer: { kind: "choice", choiceId: "left" }, grade: { ...grade, status: "correct", checks: { response: "correct" } }, helpLevel: "E", createdAt: cmDate }];
  const after = parseClassroomSession(v); assert.equal(after.attempts[0].answer.choiceId, "right"); assert.equal(after.attempts[1].helpLevel, "E");
  assert.throws(() => parseClassroomSession({ ...v, attempts: [{ ...v.attempts[1], first: true }] }));
});
test("transport binds session, action and client request; receipt may return a later current state", async () => {
  const input = { clientRequestId: cmIds.request, expectedVersion: 1, stepId: cmStep().id, action: "submit", answer: { kind: "choice", choiceId: "right" } }, calls = [];
  const session = { ...cmSession(), version: 4 }, receipt = cmReceipt();
  const api = createCourseMarketApi(async (path, options) => { calls.push({ path, options }); return path.includes(`/actions/${cmIds.request}`) ? { session, receipt } : { session, receipt, replayed: true }; });
  assert.equal((await api.act(cmIds.session, input)).session.version, 4); assert.deepEqual(calls[0].options.body, input);
  assert.equal((await api.receipt(cmIds.session, input)).receipt.sessionVersion, 2); assert.equal(calls[1].options.method, undefined);
  await assert.rejects(createCourseMarketApi(async () => ({ session, receipt: { ...receipt, clientRequestId: cmIds.other }, replayed: false })).act(cmIds.session, input), /不完整/);
  await assert.rejects(createCourseMarketApi(async () => ({ session: { ...session, id: cmIds.other }, receipt, replayed: false })).act(cmIds.session, input), /不完整/);
});
test("invalid deep links and aborted requests never reach transport", async () => {
  let calls = 0; const api = createCourseMarketApi(async () => { calls++; });
  await assert.rejects(api.load("../../x")); await assert.rejects(api.detail("solid-shapes-v1?owner=other"));
  const controller = new AbortController(); controller.abort(); await assert.rejects(api.load(cmIds.session, controller.signal), { name: "AbortError" }); assert.equal(calls, 0);
});
test("clean stale drafts adopt latest server data, dirty same-step resume retains the child's work", () => {
  const before = cmSession(), server = { ...cmSession(), version: 4, draft: { kind: "choice", choiceId: "left" } };
  assert.deepEqual(reconcileClassroomAnswer(before, server, null, null, 2), { answer: server.draft, conflict: false });
  const mine = { kind: "choice", choiceId: "right" }; assert.deepEqual(reconcileClassroomAnswer(before, server, mine, null, 2), { answer: mine, conflict: true });
  assert.deepEqual(reconcileClassroomAnswer({ ...before, status: "paused" }, { ...server, version: 5 }, mine, server.draft, 5), { answer: mine, conflict: false });
  const newStep = { ...server, currentStep: { ...server.currentStep, id: "compare-quantities-v1:practice" }, draft: null }; assert.deepEqual(reconcileClassroomAnswer(before, newStep, mine, null, 5), { answer: null, conflict: false });
});
test("long help pages preserve the audited wording and do not remove question references", () => { assert.deepEqual(courseHelpChunks("一一对应。\n\n先摆第一组。\n再摆第二组。\n\n最后看有没有剩下。"), ["一一对应。", "先摆第一组。\n再摆第二组。", "最后看有没有剩下。"]); });
test("real empty unanswered attempts retain raw {}, while an empty server draft becomes a blank editor", () => {
  const session = cmSession(); session.draft = {}; session.attempts = [{ id: cmIds.attempt, stepId: cmStep().id, number: 1, first: true, answer: {}, grade: { status: "unanswered", checks: { response: "unobserved" }, feedback: "本题尚未作答。", misconception: null, remediationId: null, advanceAllowed: false }, helpLevel: "I", createdAt: cmDate }];
  const parsed = parseClassroomSession(session); assert.deepEqual(parsed.attempts[0].answer, {}); assert.equal(parsed.attempts[0].grade.status, "unanswered"); assert.equal(parsed.draft, null);
  for (const status of ["correct", "incorrect", "invalid"]) assert.throws(() => parseClassroomSession({ ...session, attempts: [{ ...session.attempts[0], grade: { ...session.attempts[0].grade, status } }] }));
  assert.throws(() => parseClassroomSession({ ...session, attempts: [{ ...session.attempts[0], answer: { arbitrary: "not an answer" } }] }));
});
