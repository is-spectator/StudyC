import test from "node:test";
import assert from "node:assert/strict";
import { setStorageAccount, appStorage } from "../lib/account-storage.ts";
import { readCourseIntent, writeCourseIntent, clearCourseIntent } from "./reviewed-course-intent.ts";

const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222", set = "33333333-3333-4333-8333-333333333333", requestId = "44444444-4444-4444-8444-444444444444", course = "55555555-5555-4555-8555-555555555555";
const values = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key), key: (index) => [...values.keys()][index] ?? null, get length() { return values.size; } } });
const creation = { kind: "create", input: { clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 2 } };

test("creation intent survives a fresh read without changing its ID or learner snapshot", () => {
  setStorageAccount(a); writeCourseIntent(set, creation);
  assert.deepEqual(readCourseIntent(set), creation);
  assert.equal(values.size, 1);
  assert.deepEqual(Object.keys(JSON.parse([...values.values()][0])).sort(), ["intent", "schema"]);
});

test("pending create and confirm intents are scoped by account, study set and course", () => {
  setStorageAccount(b); assert.equal(readCourseIntent(set), null);
  setStorageAccount(a);
  assert.deepEqual(readCourseIntent(set), creation);
  assert.equal(readCourseIntent(b), null);
  const confirmation = { kind: "confirm", courseId: course, input: { clientRequestId: requestId, expectedVersion: 1 } };
  writeCourseIntent(set, confirmation);
  assert.deepEqual(readCourseIntent(set, course), confirmation);
  assert.equal(readCourseIntent(set, b), null);
  clearCourseIntent(set, course); assert.equal(readCourseIntent(set, course), null);
  assert.deepEqual(readCourseIntent(set), creation);
});

test("corrupt, unknown-version and invalid pending intents never become mutation payloads", () => {
  setStorageAccount(a);
  const key = `sf-k12:reviewed-course-intent:${set}:create`;
  for (const raw of ["not-json", JSON.stringify({ schema: 2, intent: creation }), JSON.stringify({ schema: 1, intent: { ...creation, input: { ...creation.input, expectedLearnerVersion: 0 } } })]) {
    appStorage.setItem(key, raw); assert.equal(readCourseIntent(set), null);
  }
  clearCourseIntent(set); assert.equal(readCourseIntent(set), null);
  setStorageAccount(null); assert.equal(readCourseIntent(set), null);
});
