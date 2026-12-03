import test from "node:test";
import assert from "node:assert/strict";
import { setStorageAccount, appStorage, captureStorageSession } from "../lib/account-storage.ts";
import { readTeachingOperation, saveTeachingOperation, clearTeachingOperation } from "./lesson-teaching-local.ts";
import { ids } from "./lesson-test-fixtures.mjs";
const values = new Map(); let rejectWrites = false;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { if (rejectWrites) throw new Error("quota"); values.set(key, value); }, removeItem: (key) => values.delete(key), key: (i) => [...values.keys()][i] ?? null, get length() { return values.size; } } });
const operation = (changes = {}) => ({ schema: 1, sessionId: ids.session, stepId: "D01", kind: "create", clientRequestId: ids.request, expectedSessionVersion: 1, turnId: null, ...changes });
test("pending create/apply/retry/cancel retains exact immutable request identity across fresh reads", () => {
  setStorageAccount(ids.learner);
  for (const kind of ["create", "retry", "apply", "cancel"]) {
    const value = operation({ kind, turnId: kind === "create" ? null : ids.event });
    assert.equal(saveTeachingOperation(value), true); assert.deepEqual(readTeachingOperation(ids.session), value);
  }
});
test("a different account cannot read, overwrite or clear the first account's request", () => {
  setStorageAccount(ids.learner); const value = operation(); saveTeachingOperation(value); const old = captureStorageSession();
  setStorageAccount(ids.course); assert.equal(old(), false); assert.equal(readTeachingOperation(ids.session), null);
  clearTeachingOperation(value); saveTeachingOperation(operation({ clientRequestId: ids.event }));
  setStorageAccount(ids.learner); assert.deepEqual(readTeachingOperation(ids.session), value);
});
test("completion from an old window cannot clear a newer pending request", () => {
  setStorageAccount(ids.learner); const old = operation(), newer = operation({ clientRequestId: ids.event });
  saveTeachingOperation(old); saveTeachingOperation(newer); clearTeachingOperation(old);
  assert.deepEqual(readTeachingOperation(ids.session), newer); clearTeachingOperation(newer); assert.equal(readTeachingOperation(ids.session), null);
});
test("quota denial reports failure and preserves the previously stored operation", () => {
  setStorageAccount(ids.learner); const old = operation(); saveTeachingOperation(old); rejectWrites = true;
  assert.equal(saveTeachingOperation(operation({ clientRequestId: ids.event })), false); rejectWrites = false;
  assert.deepEqual(readTeachingOperation(ids.session), old);
});
test("corrupt or authority-bearing persisted operations cannot be replayed", () => {
  setStorageAccount(ids.learner);
  for (const changes of [{ turnId: ids.event }, { kind: "submit" }, { expectedSessionVersion: 0 }, { stepId: "X01" }, { learnerCard: {} }, { schema: 2 }]) {
    assert.equal(saveTeachingOperation(operation(changes)), false);
    appStorage.setItem(`sf-k12:lesson-teaching-operation:${ids.session}`, JSON.stringify(operation(changes)));
    assert.equal(readTeachingOperation(ids.session), null);
  }
});
