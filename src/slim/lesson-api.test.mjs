import test from "node:test";
import assert from "node:assert/strict";
import { authApi, AuthApiError } from "../auth/api.ts";
import { createLessonApi, parseLessonDraft, parseLessonSession } from "./lesson-api.ts";
import { ids, time, graph, empty, step, session, receipt, attempt } from "./lesson-test-fixtures.mjs";
const root = `/v1/study/sets/${ids.set}`, base = `${root}/lesson-sessions/${ids.session}`;

test("knowledge-driven short lessons require an explicit practice identity and keep existing lesson bounds", () => {
  const practice={id:ids.event,title:"再试一张小图",reason:"根据本次漏数记录，练习完整列举。",kind:"practice",freshness:"fresh"};
  const value=session({stepCount:2,practice});
  assert.deepEqual(parseLessonSession(value).practice,practice);
  for(const changed of [session({stepCount:2}),session({stepCount:4,practice}),session({stepCount:2,practice:{...practice,id:"other"}}),
    session({stepCount:2,practice:{...practice,answer:"AB"}}),session({stepCount:2,practice,purpose:"formal",preparationId:ids.course})]){
    assert.throws(()=>parseLessonSession(changed),{code:"invalid_response"});
  }
  assert.equal(parseLessonSession(session()).stepCount,7);
});

test("the student DTO contains only the current step and no implicit mathematics help", () => {
  const value = parseLessonSession(session(), ids.session);
  assert.equal(value.currentStep.questionId, "D01"); assert.equal(value.delivery, null);
  assert.deepEqual(value.attempts, []); assert.equal(value.draft, null);
  for (const mutate of [
    (value) => { value.currentStep.parentScript = "答案"; },
    (value) => { value.currentStep.expectedTotal = 3; },
    (value) => { value.currentStep.futureSteps = []; },
    (value) => { value.futureSteps = [step()]; },
    (value) => { value.currentStep.answer = "AB,AC,BC"; },
  ]) { const candidate = session(); mutate(candidate); assert.throws(() => parseLessonSession(candidate), { code: "invalid_response" }); }
});

test("reverse pairs, duplicates, add/remove order and unknown adult help remain original evidence", () => {
  const raw = { ...empty(), pairs: [{ from: "A", to: "B" }, { from: "B", to: "A" }, { from: "A", to: "B" }], pairEvents: [{ kind: "add", from: "A", to: "B" }, { kind: "remove", from: "A", to: "B" }, { kind: "add", from: "B", to: "A" }], text: "我的原话\r\n\t下一行" };
  const parsed = parseLessonDraft(raw);
  assert.equal(parsed.pairs.length, 3); assert.deepEqual(parsed.pairEvents, raw.pairEvents);
  assert.equal(parsed.adultHelp, "unknown"); assert.equal(parsed.text, "我的原话\n\t下一行");
  assert.equal(raw.text.includes("\r\n"), true);
});

test("context steps carry the actual earlier graph and child's answer without a solution", () => {
  const contextStep = { ...step(), id: "I01", questionId: "I01", kind: "assessment" }; delete contextStep.responseKind; delete contextStep.context;
  const current = { ...step(), id: "I03", questionId: "I03", kind: "reflection", graph: null, usesPreviousGraph: true, responseKind: "explanation", context: { questionId: "I01", step: contextStep, answer: { ...empty(), total: 5 } } };
  const parsed = parseLessonSession(session({ stepIndex: 6, currentStep: current }));
  assert.equal(parsed.currentStep.context.answer.total, 5);
  assert.deepEqual(parsed.currentStep.context.step.graph, graph);
  const missing = structuredClone(current); missing.context = null;
  assert.throws(() => parseLessonSession(session({ currentStep: missing })), { code: "invalid_response" });
});

test("first responses and later corrections are separate and pending delivery never fabricates independent success", () => {
  const first = attempt({ response: { ...empty(), total: 5 } });
  const correction = attempt({ id: ids.event, number: 2, first: false, response: { ...empty(), total: 15 }, helpSnapshot: { ...first.helpSnapshot, acknowledgedLevel: "P", pendingDelivery: true, independence: "unknown" } });
  const value = parseLessonSession(session({ attempts: [first, correction], feedback: { text: "已记录", checks: { coverage: "unobserved", total: "correct" } } }));
  assert.equal(value.attempts[0].response.total, 5); assert.equal(value.attempts[1].response.total, 15);
  assert.equal(value.attempts[1].helpSnapshot.independence, "unknown");
  const bad = session({ feedback: { text: "已记录", checks: { expectedTotal: 15 } } });
  assert.throws(() => parseLessonSession(bad), { code: "invalid_response" });
});

test("start, current session, all actions, receipts and parent records use scoped authenticated no-store transport", async () => {
  const calls = [];
  const api = createLessonApi((path, options) => authApi(path, options, async (url, init) => {
    calls.push([url, init.method, init.body]); assert.equal(init.cache, "no-store"); assert.equal(init.credentials, "same-origin");
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.endsWith("/record")) { const { currentStep, draft, attempts, feedback, delivery, capabilities, lastOperation, ...summary } = session(); return Response.json({ record: { session: summary, attempts: [attempt()], events: [{ id: ids.event, sequence: 1, kind: "answer_submitted", questionId: "D01", createdAt: time, data: { first: true } }] } }); }
    if (url.endsWith("/sessions")) return Response.json({ session: session(), receipt: receipt("start", 1), replayed: false });
    if (url.endsWith("/actions")) return Response.json({ session: session({ version: 2 }), receipt: receipt(body.action), replayed: false });
    if (url.includes("/actions/")) return Response.json({ session: session({ version: 2 }), receipt: receipt() });
    return Response.json({ session: session() });
  }), ids.set);
  await api.start(ids.course, { clientRequestId: ids.request, expectedCourseVersion: 1 }); await api.load(ids.session);
  const common = { clientRequestId: ids.request, expectedVersion: 1, stepId: "D01" };
  for (const action of [
    { ...common, action: "submit", answer: empty() }, { ...common, action: "pause", draft: empty() }, { ...common, action: "skip", draft: null },
    { ...common, action: "next" }, { ...common, action: "resume" }, { ...common, action: "request_help" }, { ...common, action: "ack_help", deliveryId: ids.delivery },
  ]) await api.action(ids.session, action);
  await api.receipt(ids.session, ids.request); const record = await api.record(ids.session);
  assert.equal(record.attempts.length, 1); assert.equal(record.events[0].kind, "answer_submitted");
  assert.equal(calls[0][0], `${root}/courses/${ids.course}/sessions`);
  assert.equal(calls[1][0], base); assert.equal(calls.at(-2)[0], `${base}/actions/${ids.request}`);
  assert.equal(calls.at(-1)[0], `${base}/record`);
});

test("mutation retries retain the exact key and body; a receipt check issues only GET", async () => {
  const calls = [];
  const api = createLessonApi(async (path, options) => { calls.push({ path, options: structuredClone(options) }); return { session: session({ version: 2 }), receipt: receipt(), ...(options.method === "POST" ? { replayed: true } : {}) }; }, ids.set);
  const input = { clientRequestId: ids.request, expectedVersion: 1, stepId: "D01", action: "submit", answer: { ...empty(), total: 5 } };
  await api.action(ids.session, input); await api.action(ids.session, input); await api.receipt(ids.session, ids.request);
  assert.deepEqual(calls[0], calls[1]); assert.equal(calls[2].options.method, undefined); assert.equal(calls[2].options.body, undefined);
});

test("wrong identity, leaked feedback, malformed drafts and stale response references are rejected", async () => {
  assert.throws(() => parseLessonSession(session(), ids.course), { code: "invalid_response" });
  for (const changes of [{ adultHelp: "independent" }, { text: "x".repeat(4001) }, { text: "bad\0text" }, { total: -1 }, { groupCounts: [{ startId: "A", count: 1.5 }] }, { inferredSkill: "mastered" }]) assert.throws(() => parseLessonDraft({ ...empty(), ...changes }), { code: "invalid_response" });
  const api = createLessonApi(async () => ({ session: session({ version: 2 }), receipt: { ...receipt(), clientRequestId: ids.event } }), ids.set);
  await assert.rejects(api.receipt(ids.session, ids.request), { code: "invalid_response" });
});

test("invalid actions fail locally and cancelled or conflicted operations never auto-retry", async () => {
  const never = createLessonApi(async () => assert.fail("invalid action reached transport"), ids.set);
  await assert.rejects(never.action(ids.session, { clientRequestId: ids.request, expectedVersion: 0, stepId: "D01", action: "next" }), { code: "invalid_request" });
  await assert.rejects(never.action(ids.session, { clientRequestId: ids.request, expectedVersion: 1, stepId: "D01", action: "submit", answer: { ...empty(), extra: true } }), { code: "invalid_request" });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(never.load(ids.session, controller.signal), { name: "AbortError" });
  let count = 0;
  const failed = createLessonApi(async () => { count++; throw new AuthApiError("version_conflict", "请核对", 409); }, ids.set);
  await assert.rejects(failed.action(ids.session, { clientRequestId: ids.request, expectedVersion: 1, stepId: "D01", action: "next" }), { status: 409 });
  assert.equal(count, 1);
});
