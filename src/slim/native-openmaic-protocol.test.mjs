import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isNativeBeforeChat, isNativeLessonAction, isNativeLessonDraft, isTrustedNativeEvent, NATIVE_LESSON_PROTOCOL, parseNativeLaunch } from "./native-openmaic-protocol.ts";

const sessionId = randomUUID(), nonce = "a".repeat(64), url = `http://127.0.0.1:3311/studyc/classroom/${sessionId}`;
const launch = { runtime: "openmaic-native.v1", sessionId, nonce, url };
const identity = { protocol: NATIVE_LESSON_PROTOCOL, sessionId, nonce };
const draft = { ...identity, type: "studyc:lesson:draft", expectedVersion: 3, stepId: "fraction-garden:check", draftRevision: 1,
  answer: { kind: "reference_choice", choiceId: "base" }, edited: true };
const action = () => ({ ...draft, type: "studyc:lesson:action", requestId: randomUUID(), action: "save_draft" });

test("native launch accepts only a complete expected session route on an allowed transport", () => {
  assert.deepEqual(parseNativeLaunch(launch, sessionId), launch);
  assert.equal(parseNativeLaunch({ ...launch, url: url.replace("http://127.0.0.1:3311", "https://classroom.clyna.ai") }, sessionId).nonce, nonce);
  for (const change of [{ sessionId: randomUUID() }, { nonce: "short" }, { url: undefined }, { url: url + "?nonce=leak" }, { url: url + "#fragment" },
    { url: url.replace("127.0.0.1", "8.8.8.8") }, { url: url.replace("127.0.0.1", "root:secret@127.0.0.1") }, { url: url.replace("/studyc/classroom/", "/classroom/") }]) {
    assert.throws(() => parseNativeLaunch({ ...launch, ...change }, sessionId));
  }
});
test("the live iframe, its origin and this launch identity must all match", () => {
  const source = {}, data = { ...identity, type: "studyc:lesson:ready" }, event = { source, origin: "http://127.0.0.1:3311", data };
  assert.equal(isTrustedNativeEvent(event, source, launch), true);
  for (const change of [{ source: {} }, { origin: "null" }, { origin: "http://127.0.0.1:3310" }, { data: { ...data, nonce: "b".repeat(64) } },
    { data: { ...data, sessionId: randomUUID() } }, { data: { ...data, protocol: "other" } }, { data: null }]) {
    assert.equal(isTrustedNativeEvent({ ...event, ...change }, source, launch), false);
  }
  assert.equal(isTrustedNativeEvent({ ...event, source: null }, null, launch), false);
});
test("draft messages persist edits separately from authoritative actions and reject grading fields", () => {
  assert.equal(isNativeLessonDraft(draft), true);
  assert.equal(isNativeLessonAction(draft), false);
  for (const changed of [{ edited: false }, { stepId: null }, { draftRevision: -1 }, { expectedVersion: 0 }, { correct: true },
    { answer: { kind: "reference_choice", choiceId: "teacher-answer" } }]) assert.equal(isNativeLessonDraft({ ...draft, ...changed }), false);
});
test("completed classroom navigation accepts null step while mutations require a current step", () => {
  const m = action();
  assert.equal(isNativeLessonAction(m), true);
  assert.equal(isNativeLessonAction({ ...m, action: "leave", stepId: null, answer: null, edited: false }), true);
  assert.equal(isNativeLessonAction({ ...m, action: "next", stepId: null }), false);
  assert.equal(isNativeLessonAction({ ...m, action: "submit", answer: null }), false);
  assert.equal(isNativeLessonAction({ ...m, action: "ack_help", deliveryId: randomUUID() }), true);
  for (const changed of [{ action: "ack_help" }, { action: "promote_mastery" }, { grade: "correct" }, { requestId: "reused-key" }, { nonce: "" }, { protocol: undefined }])
    assert.equal(isNativeLessonAction({ ...m, ...changed }), false);
});
test("chat preparation has a separate correlation ID and cannot carry a grade or action", () => {
  const message = { ...identity, type: "studyc:native:before-chat", requestId: randomUUID() };
  assert.equal(isNativeBeforeChat(message), true);
  assert.equal(isNativeLessonAction(message), false);
  for (const changed of [{ requestId: "not-a-uuid" }, { protocol: "other" }, { nonce: "" }, { action: "submit" }, { answer: draft.answer }, { grade: "correct" }])
    assert.equal(isNativeBeforeChat({ ...message, ...changed }), false);
});
test("adult help is an explicit submission fact, optional with a conservative default", () => {
  const m = { ...action(), action: "submit" };
  assert.equal(isNativeLessonAction(m), true);
  for (const adultHelp of ["unknown", "none", "access_only", "math_hint", "answer"]) assert.equal(isNativeLessonAction({ ...m, adultHelp }), true);
  for (const adultHelp of [true, null, undefined, "inferred_none", "I"]) assert.equal(isNativeLessonAction({ ...m, adultHelp }), false);
  for (const kind of ["save_draft", "next", "request_help", "pause", "finish", "leave"]) assert.equal(isNativeLessonAction({ ...m, action: kind, adultHelp: "none" }), false);
  assert.equal(isNativeLessonDraft({ ...draft, adultHelp: "none" }), false);
});
