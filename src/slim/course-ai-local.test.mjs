import test from "node:test";
import assert from "node:assert/strict";
import { captureStorageSession, setStorageAccount } from "../lib/account-storage.ts";
import { clearCourseAiDraft, clearCourseAiIntent, otherCourseAiDrafts, readCourseAiDraft, readCourseAiIntent, saveCourseAiDraft, saveCourseAiIntent } from "./course-ai-local.ts";
import { cmIds, cmStep } from "./course-market-fixtures.mjs";
const values = new Map(); let fail = false;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: k => values.get(k) ?? null, setItem: (k, v) => { if (fail) throw Error("quota"); values.set(k, v); }, removeItem: k => values.delete(k), key: i => [...values.keys()][i] ?? null, get length() { return values.size; } } });
const question = () => ({ schema: 1, sessionId: cmIds.session, kind: "create", input: { clientRequestId: cmIds.request, expectedVersion: 1, stepId: cmStep().id, text: "  为什么\r\n可以？  " } });
test("unresolved question uses immutable original key/body through refresh and step/version changes", () => {
  setStorageAccount(cmIds.user); const original = question(); assert.equal(saveCourseAiIntent(original), true); assert.deepEqual(readCourseAiIntent(cmIds.session), original);
  assert.equal(saveCourseAiIntent({ ...original, input: { ...original.input, expectedVersion: 2 } }), false); assert.equal(saveCourseAiIntent({ ...original, input: { ...original.input, text: "为什么\n可以？" } }), false); assert.deepEqual(readCourseAiIntent(cmIds.session), original);
  clearCourseAiIntent({ ...original, input: { ...original.input, clientRequestId: cmIds.other } }); assert.deepEqual(readCourseAiIntent(cmIds.session), original); clearCourseAiIntent(original); assert.equal(readCourseAiIntent(cmIds.session), null);
});
test("apply and cancel recover by same turn; retry recovers the same retry client key", () => {
  setStorageAccount(cmIds.user);
  for (const intent of [{ schema: 1, sessionId: cmIds.session, kind: "apply", turnId: cmIds.attempt }, { schema: 1, sessionId: cmIds.session, kind: "cancel", turnId: cmIds.attempt }, { schema: 1, sessionId: cmIds.session, kind: "retry", turnId: cmIds.attempt, input: { clientRequestId: cmIds.request } }]) { assert.equal(saveCourseAiIntent(intent), true); assert.deepEqual(readCourseAiIntent(cmIds.session), intent); assert.equal(saveCourseAiIntent({ ...intent, turnId: cmIds.other }), false); clearCourseAiIntent(intent); }
});
test("unsent question drafts are account/session/step scoped and a sent question cannot delete a newer draft", () => {
  setStorageAccount(cmIds.user); assert.equal(saveCourseAiDraft(cmIds.session, cmStep().id, "第一问"), true); assert.equal(readCourseAiDraft(cmIds.session, cmStep().id), "第一问"); assert.equal(readCourseAiDraft(cmIds.session, "compare-quantities-v1:practice"), "");
  saveCourseAiDraft(cmIds.session, cmStep().id, "新的未发送问题"); clearCourseAiDraft(cmIds.session, cmStep().id, "第一问"); assert.equal(readCourseAiDraft(cmIds.session, cmStep().id), "新的未发送问题");
  const current = captureStorageSession(); saveCourseAiIntent(question()); setStorageAccount(cmIds.other); assert.equal(current(), false); assert.equal(readCourseAiIntent(cmIds.session), null); assert.equal(readCourseAiDraft(cmIds.session, cmStep().id), ""); setStorageAccount(cmIds.user); clearCourseAiIntent(question());
});
test("quota or absent storage blocks a fresh request without claiming persistence and keeps existing draft intact", () => {
  setStorageAccount(cmIds.user); const before = readCourseAiDraft(cmIds.session, cmStep().id); fail = true; assert.equal(saveCourseAiIntent(question()), false); assert.equal(saveCourseAiDraft(cmIds.session, cmStep().id, "无法保存的新问题"), false); assert.equal(readCourseAiDraft(cmIds.session, cmStep().id), before); fail = false;
  setStorageAccount(null); assert.equal(saveCourseAiIntent(question()), false); assert.equal(saveCourseAiDraft(cmIds.session, cmStep().id, "test"), false); setStorageAccount(cmIds.user);
});
test("continuing the left lesson without sending a question leaves the earlier question readable after refresh", () => {
  setStorageAccount(cmIds.user); saveCourseAiDraft(cmIds.session, cmStep().id, "还没问出的第一步问题");
  assert.deepEqual(otherCourseAiDrafts(cmIds.session, "compare-quantities-v1:example"), [{ stepId: cmStep().id, text: "还没问出的第一步问题" }]);
  assert.deepEqual(otherCourseAiDrafts(cmIds.session, cmStep().id), []); setStorageAccount(cmIds.other); assert.deepEqual(otherCourseAiDrafts(cmIds.session, "compare-quantities-v1:example"), []); setStorageAccount(cmIds.user);
});
