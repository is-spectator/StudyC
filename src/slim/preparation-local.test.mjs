import test from "node:test";
import assert from "node:assert/strict";
import { setStorageAccount, appStorage } from "../lib/account-storage.ts";
import { savePreparationIntent, readPreparationIntent, clearPreparationIntent, savePreparationSettings, readPreparationSettings, saveAdaptiveStart, readAdaptiveStart, clearAdaptiveStart, saveLessonSetupContext, readLessonSetupContext } from "./preparation-local.ts";
import { readStartLessonIntent, startLessonIntent, readLessonReadingPosition, saveLessonReadingPosition } from "./lesson-local.ts";
import { lessonReadingChunks } from "./lesson-presentation.ts";
import { createLessonApi } from "./lesson-api.ts";
import { settings } from "./adaptive-test-fixtures.mjs";
import { ids } from "./lesson-test-fixtures.mjs";
const values = new Map(); let fail = false;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => { if (fail) throw Error("quota"); values.set(k, v); }, removeItem: (k) => values.delete(k), key: (i) => [...values.keys()][i] ?? null, get length() { return values.size; } } });
const intent = () => ({ schema: 1, setId: ids.set, preparationId: null, kind: "create", input: { clientRequestId: ids.request, expectedLearnerVersion: 1, settings: settings() } });
test("immutable create/build/diagnostic request bodies survive refresh and cannot be silently changed under one key", () => {
  setStorageAccount(ids.learner); const first = intent(); assert.equal(savePreparationIntent(first), true); assert.deepEqual(readPreparationIntent(ids.set, null), first);
  assert.equal(savePreparationIntent({ ...first, input: { ...first.input, settings: { ...first.input.settings, adultAvailability: "none" } } }), false);
  assert.deepEqual(readPreparationIntent(ids.set, null), first); clearPreparationIntent(first);
  for (const kind of ["diagnostic", "build"]) { const next = { schema: 1, setId: ids.set, preparationId: ids.event, kind, input: { clientRequestId: ids.request, expectedVersion: 2 } }; assert.equal(savePreparationIntent(next), true); assert.deepEqual(readPreparationIntent(ids.set, ids.event), next); clearPreparationIntent(next); }
});
test("account or set switch cannot read or overwrite another child's pending preparation", () => {
  setStorageAccount(ids.learner); savePreparationIntent(intent()); setStorageAccount(ids.course); assert.equal(readPreparationIntent(ids.set, null), null); assert.equal(readPreparationIntent(ids.course, null), null);
  setStorageAccount(ids.learner); assert.deepEqual(readPreparationIntent(ids.set, null), intent());
});
test("editable current settings preserve an empty minute field without treating it as zero", () => {
  const draft = { ...settings(), adultAvailability: "", sessionMinutes: "" }; setStorageAccount(ids.learner);
  assert.equal(savePreparationSettings(ids.set, draft), true); assert.deepEqual(readPreparationSettings(ids.set), draft);
});
test("quota failure cannot replace an original request or claim it was cached", () => {
  setStorageAccount(ids.learner); const before = readPreparationIntent(ids.set, null); fail = true; assert.equal(savePreparationIntent(intent()), false); fail = false; assert.deepEqual(readPreparationIntent(ids.set, null), before);
});
test("new start persists full explicit child/adult payload and refuses edits until it is resolved", () => {
  setStorageAccount(ids.learner); const input = { clientRequestId: ids.request, expectedCourseVersion: 1, adultAvailability: "present", childChoice: { presentationPreference: "try_first", expressionPreference: "written" } };
  assert.equal(saveAdaptiveStart(ids.set, ids.course, input), true); assert.deepEqual(readAdaptiveStart(ids.set, ids.course), input);
  assert.equal(saveAdaptiveStart(ids.set, ids.course, { ...input, adultAvailability: "none" }), false);
  setStorageAccount(ids.course); assert.equal(readAdaptiveStart(ids.set, ids.course), null); setStorageAccount(ids.learner); clearAdaptiveStart(ids.set, ids.course, input); assert.equal(readAdaptiveStart(ids.set, ids.course), null);
});
test("historical two-field unknown start remains unchanged before an explicit new adult request", () => {
  setStorageAccount(ids.learner); const old = startLessonIntent(ids.course); assert.deepEqual(readStartLessonIntent(ids.course), old); assert.equal(Object.hasOwn(old, "adultAvailability"), false);
  assert.equal(saveAdaptiveStart(ids.set, ids.course, old), true); assert.deepEqual(readAdaptiveStart(ids.set, ids.course), old);
  assert.equal(saveAdaptiveStart(ids.set, ids.course, { ...old, adultAvailability: "present" }), false);
});
test("cached handoff metadata contains preferences but no parent answers or inferred mathematical capability", () => {
  setStorageAccount(ids.learner); const context = { schema: 1, setId: ids.set, courseId: ids.course, preparationId: ids.event, adultRequired: true, childChoice: { presentationPreference: "show_first", expressionPreference: "point" } };
  assert.equal(saveLessonSetupContext(context), true); assert.deepEqual(readLessonSetupContext(ids.set, ids.course), context);
  assert.equal(JSON.stringify(readLessonSetupContext(ids.set, ids.course)).includes("answer"), false);
});
test("empty child overrides are never transmitted; absence can retain a previously frozen classroom", async () => {
  const no = createLessonApi(async () => assert.fail("empty childChoice reached transport"), ids.set);
  await assert.rejects(no.start(ids.course, { clientRequestId: ids.request, expectedCourseVersion: 1, adultAvailability: "present", childChoice: {} }), { code: "invalid_request" });
});
test("partial one-action reading position restores only within the same account/current content and never invents ACK", () => {
  setStorageAccount(ids.learner); assert.equal(saveLessonReadingPosition(ids.session, "G02", ids.delivery, 2, 8), true); assert.equal(readLessonReadingPosition(ids.session, "G02", ids.delivery, 8), 2);
  assert.equal(readLessonReadingPosition(ids.session, "G02", ids.delivery, 9), 0); assert.equal(readLessonReadingPosition(ids.session, "G02", ids.event, 8), 0);
  setStorageAccount(ids.course); assert.equal(readLessonReadingPosition(ids.session, "G02", ids.delivery, 8), 0); setStorageAccount(ids.learner);
  assert.equal(saveLessonReadingPosition(ids.session, "G02", ids.delivery, 8, 8), false); assert.equal(readLessonReadingPosition(ids.session, "G02", ids.delivery, 8), 2);
  assert.equal(appStorage.keys().some((key) => key.includes("ack_help")), false);
});
test("one-action chunks retain exact approved formula/group lines and compact text remains whole", () => {
  const text = "先找 A 组。\n\nAB、AC、AD：3条\nBC、BD：2条\n\n3＋2＋1＝6";
  assert.deepEqual(lessonReadingChunks(text, "one_action"), ["先找 A 组。", "AB、AC、AD：3条\nBC、BD：2条", "3＋2＋1＝6"]);
  assert.deepEqual(lessonReadingChunks(text, "compact"), [text]);
});
