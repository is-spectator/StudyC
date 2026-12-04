import test from "node:test";
import assert from "node:assert/strict";
import { appStorage, captureStorageSession, setStorageAccount } from "../lib/account-storage.ts";
import { answerDescription, saveMarketStart, readMarketStart, clearMarketStart, saveClassroomAction, readClassroomAction, clearClassroomAction, saveClassroomDraft, readClassroomDraft, restoredClassroomDraft, otherClassroomDrafts, backupClassroomDraft, readClassroomBackup } from "./course-market-local.ts";
import { cmIds, cmSession, cmStep } from "./course-market-fixtures.mjs";
const values = new Map(); let fail = false;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: k => values.get(k) ?? null, setItem: (k, v) => { if (fail) throw Error("quota"); values.set(k, v); }, removeItem: k => values.delete(k), key: i => [...values.keys()][i] ?? null, get length() { return values.size; } } });
test("opening and action retries persist the identical immutable payload", () => {
  setStorageAccount(cmIds.user); const start = { clientRequestId: cmIds.request, courseId: "compare-quantities-v1" };
  assert.equal(saveMarketStart(start), true); assert.deepEqual(readMarketStart(start.courseId), start); assert.equal(saveMarketStart({ ...start, presentationPreference: "try_first" }), false); assert.deepEqual(readMarketStart(start.courseId), start); clearMarketStart(start);
  const action = { clientRequestId: cmIds.request, expectedVersion: 2, stepId: cmStep().id, action: "pause", draft: { kind: "number", value: 0 } };
  assert.equal(saveClassroomAction(cmIds.session, action), true); assert.equal(saveClassroomAction(cmIds.session, { ...action, expectedVersion: 3 }), false); assert.deepEqual(readClassroomAction(cmIds.session), action);
  clearClassroomAction(cmIds.session, { ...action, clientRequestId: cmIds.other }); assert.deepEqual(readClassroomAction(cmIds.session), action); clearClassroomAction(cmIds.session, action); assert.equal(readClassroomAction(cmIds.session), null);
});
test("account changes cannot read another child's requests, drafts or backup copies", () => {
  setStorageAccount(cmIds.user); const current = captureStorageSession(); saveClassroomDraft(cmIds.session, cmStep().id, 1, { kind: "number", value: 0 }, null); backupClassroomDraft(cmIds.session, cmStep().id, { kind: "number", value: 0 });
  setStorageAccount(cmIds.other); assert.equal(current(), false); assert.equal(readClassroomDraft(cmIds.session, cmStep().id), null); assert.equal(readClassroomBackup(cmIds.session), null); assert.equal(readClassroomAction(cmIds.session), null);
  setStorageAccount(cmIds.user); assert.equal(readClassroomBackup(cmIds.session).answer.value, 0);
});
test("a clean empty desktop cache cannot mask a mobile's later saved answer", () => {
  setStorageAccount(cmIds.user); const step = cmStep().id; assert.equal(saveClassroomDraft(cmIds.session, step, 1, null, null), true);
  const fresh = { ...cmSession(), version: 4, draft: { kind: "choice", choiceId: "left" } }; assert.deepEqual(restoredClassroomDraft(fresh), { answer: fresh.draft, conflict: false });
});
test("dirty cache survives refresh, reports CAS conflict, and remains visible after another step", () => {
  setStorageAccount(cmIds.user); const mine = { kind: "choice", choiceId: "right" }; saveClassroomDraft(cmIds.session, cmStep().id, 1, mine, null);
  assert.deepEqual(restoredClassroomDraft(cmSession()), { answer: mine, conflict: false });
  const fresh = { ...cmSession(), version: 4, draft: { kind: "choice", choiceId: "left" } }; assert.deepEqual(restoredClassroomDraft(fresh), { answer: mine, conflict: true });
  assert.equal(otherClassroomDrafts(cmIds.session, "compare-quantities-v1:example")[0].stepId, cmStep().id); assert.equal(otherClassroomDrafts(cmIds.session, cmStep().id).length, 0);
  backupClassroomDraft(cmIds.session, cmStep().id, mine); saveClassroomDraft(cmIds.session, cmStep().id, 4, fresh.draft, fresh.draft); assert.deepEqual(readClassroomBackup(cmIds.session).answer, mine); assert.equal(readClassroomDraft(cmIds.session, cmStep().id).dirty, false);
});
test("silent or throwing quota failures never claim a request or overwritten copy was saved", () => {
  setStorageAccount(cmIds.user); const before = readClassroomBackup(cmIds.session); fail = true;
  assert.equal(saveMarketStart({ clientRequestId: cmIds.request, courseId: "solid-shapes-v1" }), false); assert.equal(backupClassroomDraft(cmIds.session, cmStep().id, null), false); assert.deepEqual(readClassroomBackup(cmIds.session), before); fail = false;
  setStorageAccount(null); assert.equal(saveClassroomDraft(cmIds.session, cmStep().id, 1, null, null), false); setStorageAccount(cmIds.user);
});
test("malformed cached answers cannot become a submitted draft", () => { setStorageAccount(cmIds.user); const key = `sf-k12:course-market:v1:draft:${cmIds.session}:bad`; appStorage.setItem(key, JSON.stringify({ schema: 1, sessionId: cmIds.session, stepId: "bad", baseVersion: 1, answer: { kind: "number", value: "0" }, baseline: null, dirty: true, updatedAt: new Date().toISOString() })); assert.equal(readClassroomDraft(cmIds.session, "bad"), null); assert.equal(answerDescription({}), "未填写"); });
