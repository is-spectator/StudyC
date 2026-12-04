import test from "node:test";
import assert from "node:assert/strict";
import { authApi, AuthApiError } from "../auth/api.ts";
import { createLessonTeachingApi, parseLessonTeachingTurn, parseTeachingApplyResult, teachingTurnIsCurrent } from "./lesson-teaching-api.ts";
import { ids, time, session, receipt } from "./lesson-test-fixtures.mjs";
const turn = (changes = {}) => ({ id: ids.event, jobId: ids.attempt, sessionId: ids.session, sessionVersion: 1, stepId: "D01", status: "queued", disposition: "active", suggestsPause: false, deliveryId: null, deliveredSessionVersion: null, errorCode: null, createdAt: time, updatedAt: time, ...changes });
const applied = (changes = {}) => ({ status: "applied", session: session({ version: 2, delivery: { deliveryId: ids.delivery, helpId: "D01-P", kind: "hint", level: "P", text: "本步审核提示", status: "issued" } }), turn: turn({ status: "succeeded", disposition: "delivered", deliveryId: ids.delivery, deliveredSessionVersion: 2 }), receipt: receipt("request_help", 2), replayed: false, ...changes });
const base = `/v1/study/sets/${ids.set}/lesson-sessions/${ids.session}/teaching-turns`;

test("knowledge advice distinguishes independent attempts and scheduled practice from mathematical help",()=>{
  for(const action of ["try","practice","help","pause"]){
    const advice={action,reason:"保留已有端点表现，再观察完整列举。",practiceTitle:action==="practice"?"换一张图再练":null};
    const value=turn({status:"succeeded",suggestsPause:action==="pause",knowledgeAdvice:advice});
    assert.deepEqual(parseLessonTeachingTurn(value,ids.session).knowledgeAdvice,advice);
    assert.equal(parseTeachingApplyResult(applied({session:session({version:2}),turn:turn({status:"succeeded",disposition:"delivered",deliveredSessionVersion:2,knowledgeAdvice:advice})}),ids.session,ids.event).turn.knowledgeAdvice.action,action);
  }
  const advice={action:"practice",reason:"先核查核心目标",practiceTitle:"小图练习"};
  for(const value of [turn({knowledgeAdvice:advice}),turn({status:"succeeded",disposition:"discarded",knowledgeAdvice:advice}),turn({status:"succeeded",knowledgeAdvice:{...advice,action:"mastered"}}),
    turn({status:"succeeded",knowledgeAdvice:{...advice,practiceTitle:null}}),turn({status:"succeeded",knowledgeAdvice:{...advice,parentReason:"原模型文字"}})]){
    assert.throws(()=>parseLessonTeachingTurn(value,ids.session),{code:"invalid_response"});
  }
});

test("safe teaching turns reject model prose, private card, protocol and future answers", () => {
  assert.deepEqual(parseLessonTeachingTurn(turn(), ids.session), turn());
  for (const extra of [{ parentReason: "推断" }, { text: "55" }, { snapshot: {} }, { learnerCard: {} }, { protocolVersion: "private" }, { futureSteps: [] }]) {
    assert.throws(() => parseLessonTeachingTurn({ ...turn(), ...extra }, ids.session), { code: "invalid_response" });
  }
});
test("turn identities, lifecycle and pause suggestion are checked before presentation", () => {
  for (const changes of [{ sessionId: ids.course }, { id: "other" }, { sessionVersion: 0 }, { stepId: "future" }, { status: "generating" }, { suggestsPause: true }, { disposition: "delivered" }, { deliveryId: ids.delivery }]) {
    assert.throws(() => parseLessonTeachingTurn(turn(changes), ids.session), { code: "invalid_response" });
  }
  assert.equal(parseLessonTeachingTurn(turn({ status: "succeeded", suggestsPause: true }), ids.session).suggestsPause, true);
});
test("old step/version, paused, completed and discarded proposals never become a current child suggestion", () => {
  assert.equal(teachingTurnIsCurrent(turn(), session()), true);
  for (const value of [session({ version: 2 }), session({ status: "paused" }), session({ id: ids.course }), session({ currentStep: null, status: "completed" }), session({ currentStep: { ...session().currentStep, id: "D02" } })]) assert.equal(teachingTurnIsCurrent(turn(), value), false);
  assert.equal(teachingTurnIsCurrent(turn({ disposition: "discarded" }), session()), false);
});
test("apply replays accept the other window's genuine original receipt and a newer current session", () => {
  const result = parseTeachingApplyResult(applied({ receipt: { ...receipt("request_help", 2), clientRequestId: ids.course }, replayed: true }), ids.session, ids.event);
  assert.equal(result.receipt.clientRequestId, ids.course); assert.equal(result.session.delivery.status, "issued");
  const newer = applied({ session: session({ version: 8, currentStep: { ...session().currentStep, id: "D02", questionId: "D02" } }), replayed: true });
  assert.equal(parseTeachingApplyResult(newer, ids.session, ids.event).session.version, 8);
});
test("forged apply receipt, wrong turn, mismatched delivery and impossible versions are rejected", () => {
  for (const changes of [{ receipt: receipt("submit", 2) }, { receipt: receipt("request_help", 3) }, { turn: turn({ id: ids.course }) }, { session: session({ version: 2 }) }, { session: session() }, { parentReason: "不要下发" }]) {
    assert.throws(() => parseTeachingApplyResult(applied(changes), ids.session, ids.event), { code: "invalid_response" });
  }
});
test("offer-pause apply is a saved suggestion, never an automatic pause or fabricated mathematical delivery", () => {
  const result = parseTeachingApplyResult(applied({ turn: turn({ status: "succeeded", disposition: "delivered", deliveredSessionVersion: 2 }), session: session({ version: 2 }) }), ids.session, ids.event);
  assert.equal(result.session.status, "active"); assert.equal(result.session.delivery, null);
});
test("stale apply keeps current classroom and preserves historical delivered facts after reset", () => {
  const result = { status: "stale", session: session({ version: 4 }), turn: turn({ disposition: "discarded" }) };
  assert.equal(parseTeachingApplyResult(result, ids.session, ids.event).status, "stale");
  assert.throws(() => parseTeachingApplyResult({ ...result, turn: turn() }, ids.session, ids.event), { code: "invalid_response" });
  const historical = { status: "stale", session: session({ version: 4 }), turn: applied().turn };
  const parsed = parseTeachingApplyResult(historical, ids.session, ids.event);
  assert.equal(parsed.status, "stale"); assert.equal(parsed.turn.disposition, "delivered"); assert.equal(parsed.turn.deliveryId, ids.delivery);
  assert.throws(() => parseTeachingApplyResult({ ...historical, session: session() }, ids.session, ids.event), { code: "invalid_response" });
});
test("all teaching transport uses scoped authenticated no-store requests and cancel carries an empty object", async () => {
  const calls = [];
  const api = createLessonTeachingApi((path, options) => authApi(path, options, async (url, init) => {
    calls.push([url, init.method, init.body]); assert.equal(init.cache, "no-store"); assert.equal(init.credentials, "same-origin");
    return Response.json(url.endsWith("/apply") ? applied() : url === base && init.method === "GET" ? { enabled: true, items: [turn()] } : { turn: turn(), ...(init.method === "POST" && !url.endsWith("/cancel") ? { replayed: false } : {}) });
  }), ids.set, ids.session);
  await api.list(); await api.create({ clientRequestId: ids.request, expectedSessionVersion: 1 }); await api.load(ids.event); await api.cancel(ids.event); await api.retry(ids.event, ids.request); await api.apply(ids.event, { clientRequestId: ids.request, expectedSessionVersion: 1 });
  assert.deepEqual(calls.map((c) => c[0]), [base, base, `${base}/${ids.event}`, `${base}/${ids.event}/cancel`, `${base}/${ids.event}/retry`, `${base}/${ids.event}/apply`]);
  assert.equal(calls[3][2], "{}");
});
test("unknown mutations are not auto-retried, and explicit recovery reuses identical key and payload", async () => {
  const calls = [], api = createLessonTeachingApi(async (path, options) => { calls.push([path, structuredClone(options)]); throw new AuthApiError("connection_lost", "结果未知"); }, ids.set, ids.session);
  const input = { clientRequestId: ids.request, expectedSessionVersion: 1 };
  await assert.rejects(api.create(input)); assert.equal(calls.length, 1);
  await assert.rejects(api.create(input)); assert.deepEqual(calls[0], calls[1]);
  await assert.rejects(api.apply(ids.event, input)); await assert.rejects(api.apply(ids.event, input)); assert.deepEqual(calls[2], calls[3]);
});
test("invalid teaching inputs, duplicate lists and aborted responses never reach child state", async () => {
  const no = createLessonTeachingApi(async () => assert.fail("transport"), ids.set, ids.session);
  for (const value of [{ clientRequestId: "bad", expectedSessionVersion: 1 }, { clientRequestId: ids.request, expectedSessionVersion: 0 }, { clientRequestId: ids.request, expectedSessionVersion: 1, learnerId: ids.learner }]) await assert.rejects(no.create(value), { code: "invalid_request" });
  const duplicate = createLessonTeachingApi(async () => ({ enabled: true, items: [turn(), turn()] }), ids.set, ids.session);
  await assert.rejects(duplicate.list(), { code: "invalid_response" });
  const controller = new AbortController(); controller.abort(); await assert.rejects(no.list(controller.signal), { name: "AbortError" });
  const lateController = new AbortController(); let received = 0;
  const late = createLessonTeachingApi(async () => { received++; lateController.abort(); return { turn: turn() }; }, ids.set, ids.session);
  await assert.rejects(late.load(ids.event, lateController.signal), { name: "AbortError" });
  assert.equal(received, 1, "a response arriving after account/unmount abort is discarded too");
});
