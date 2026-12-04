import test from "node:test";
import assert from "node:assert/strict";
import { courseAiIsOutdated, courseAiIsPolling, createCourseAiApi, normalizedCourseQuestion, parseCourseAiTurn, validCourseAiQuestion, validCourseQuestionText } from "./course-ai-api.ts";
import { cmIds, cmDate, cmReceipt, cmSession, cmStep } from "./course-market-fixtures.mjs";
const turn = () => ({ id: cmIds.attempt, question: "为什么不能只看大小？", status: "queued", disposition: "active", sessionVersion: 1, stepId: cmStep().id, errorCode: null, createdAt: cmDate });
const input = () => ({ clientRequestId: cmIds.request, expectedVersion: 1, stepId: cmStep().id, text: "为什么不能只看大小？" });
test("safe queued/succeeded turn projections never carry generated text before explicit apply", () => {
  assert.equal(parseCourseAiTurn(turn()).status, "queued"); assert.equal(parseCourseAiTurn({ ...turn(), status: "succeeded" }).status, "succeeded");
  for (const extra of [{ answer: "答案" }, { result: { answer: "答案" } }, { text: "讲解" }, { jobId: cmIds.other }, { context: cmStep() }]) assert.throws(() => parseCourseAiTurn({ ...turn(), ...extra }), /不完整/);
  assert.throws(() => parseCourseAiTurn({ ...turn(), disposition: "applied" }));
  assert.throws(() => parseCourseAiTurn({ ...turn(), errorCode: "http://private-config" }));
});
test("natural questions preserve raw request bytes while matching server CRLF and trim normalization", async () => {
  const raw = "  第一行\r\n\t第二行  "; assert.equal(validCourseQuestionText(raw), true); assert.equal(normalizedCourseQuestion(raw), "第一行\n\t第二行");
  for (const bad of [" ", "\u0000", "孤立\ud800", "a\rb", "x".repeat(1001)]) assert.equal(validCourseQuestionText(bad), false);
  assert.equal(validCourseQuestionText("为什么🙂"), true);
  let sent; const api = createCourseAiApi(async (_path, options) => { sent = options.body; return { turn: { ...turn(), question: normalizedCourseQuestion(raw) }, replayed: false }; }, cmIds.session);
  const body = { ...input(), text: raw }; await api.create(body); assert.deepEqual(sent, body); assert.equal(validCourseAiQuestion({ ...body, userId: cmIds.other }), false);
});
test("polling and display eligibility follow actual status, step and version without rewriting applied history", () => {
  assert.equal(courseAiIsPolling(turn()), true); assert.equal(courseAiIsPolling({ ...turn(), status: "running" }), true);
  for (const status of ["succeeded", "failed", "cancelled", "interrupted"]) assert.equal(courseAiIsPolling({ ...turn(), status }), false);
  assert.equal(courseAiIsPolling({ ...turn(), disposition: "discarded" }), false);
  assert.equal(courseAiIsOutdated(turn(), cmSession()), false); assert.equal(courseAiIsOutdated(turn(), { ...cmSession(), version: 2 }), true);
  assert.equal(courseAiIsOutdated(turn(), { ...cmSession(), currentStep: { ...cmStep(), id: "compare-quantities-v1:practice" } }), true);
  assert.equal(courseAiIsOutdated({ ...turn(), status: "succeeded", disposition: "applied" }, { ...cmSession(), version: 4 }), false);
});
test("creation binds the frozen version, step and original question; deep-link failures never transport", async () => {
  let calls = 0; const api = createCourseAiApi(async () => { calls++; return { turn: turn(), replayed: true }; }, cmIds.session);
  assert.equal((await api.create(input())).replayed, true);
  await assert.rejects(api.create({ ...input(), expectedVersion: 2 }), /不完整/);
  await assert.rejects(api.create({ ...input(), text: "另一个问题" }), /不完整/);
  await assert.rejects(api.get("../../someone")); assert.equal(calls, 3);
  assert.throws(() => createCourseAiApi(async () => ({}), "../x"));
});
test("list/get/cancel/retry use exact endpoint/body and reject a different turn", async () => {
  const calls = [], api = createCourseAiApi(async (path, options) => { calls.push({ path, options }); if (path.endsWith('/retry')) return { turn: { ...turn(), status: "queued" }, replayed: true }; if (path.endsWith('/cancel')) return { turn: { ...turn(), status: "cancelled", disposition: "discarded" } }; if (path.endsWith('/'+cmIds.attempt)) return { turn: turn() }; return { available: false, items: [turn()] }; }, cmIds.session);
  assert.equal((await api.list()).available, false); await api.get(cmIds.attempt); await api.cancel(cmIds.attempt); const retry = { clientRequestId: cmIds.request }; assert.equal((await api.retry(cmIds.attempt, retry)).replayed, true);
  assert.deepEqual(calls[2].options.body, {}); assert.deepEqual(calls[3].options.body, retry); assert.equal(calls[0].options.method, undefined);
  await assert.rejects(createCourseAiApi(async () => ({ turn: { ...turn(), id: cmIds.other } }), cmIds.session).get(cmIds.attempt), /不完整/);
});
test("apply explicitly obtains model E delivery, allows stable receipt replay with latest session and rejects other ownership/action", async () => {
  const session = { ...cmSession(), version: 3, delivery: { id: cmIds.delivery, helpId: "model:"+cmIds.attempt, level: "E", text: "先一个对一个配，看看有没有多出来的。", status: "issued", source: "model", createdAt: cmDate } }, receipt = cmReceipt("request_help", 2), calls = [];
  const api = createCourseAiApi(async (path, options) => { calls.push({ path, options }); return { session, receipt, replayed: true }; }, cmIds.session);
  const result = await api.apply(cmIds.attempt); assert.equal(result.session.delivery.source, "model"); assert.equal(result.session.delivery.status, "issued"); assert.equal(result.receipt.sessionVersion, 2); assert.deepEqual(calls[0].options.body, {});
  await assert.rejects(createCourseAiApi(async () => ({ session, receipt: { ...receipt, action: "submit" }, replayed: false }), cmIds.session).apply(cmIds.attempt), /不完整/);
  await assert.rejects(createCourseAiApi(async () => ({ session: { ...session, id: cmIds.other }, receipt, replayed: false }), cmIds.session).apply(cmIds.attempt), /不完整/);
});
test("abort cancels list polling before or after the transport without yielding stale state", async () => {
  const controller = new AbortController(); let calls = 0; controller.abort(); await assert.rejects(createCourseAiApi(async () => { calls++; }, cmIds.session).list(controller.signal), { name: "AbortError" }); assert.equal(calls, 0);
  const after = new AbortController(); await assert.rejects(createCourseAiApi(async () => { after.abort(); return { available: true, items: [] }; }, cmIds.session).list(after.signal), { name: "AbortError" });
});
