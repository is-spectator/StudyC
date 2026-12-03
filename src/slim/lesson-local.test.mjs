import test from "node:test";
import assert from "node:assert/strict";
import { setStorageAccount } from "../lib/account-storage.ts";
import { localLessonDraftState, preserveLessonDraft, readPreservedLessonDrafts, readLocalLessonDraft, readUnsubmittedLessonDrafts, resolveLessonCache, saveLocalLessonDraft } from "./lesson-local.ts";
import { empty, ids } from "./lesson-test-fixtures.mjs";

const values = new Map();
let rejectWrites = false;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => { if (rejectWrites) throw new Error("quota"); values.set(key, value); },
  removeItem: (key) => values.delete(key), key: (index) => [...values.keys()][index] ?? null,
  get length() { return values.size; },
} });
const current = (text) => ({ schema: 1, sessionId: ids.session, stepId: "D01", baseVersion: 1, draft: { ...empty(), text, pairs: [{ from: "B", to: "A" }], pairEvents: [{ kind: "add", from: "B", to: "A" }] }, selectedEndpoint: "C" });

test("adopting latest can keep an independent old-draft backup across overwrite and fresh read", () => {
  setStorageAccount(ids.learner);
  const oldB = current("旧 B 草稿");
  assert.equal(saveLocalLessonDraft(oldB), true);
  const archive = preserveLessonDraft(oldB);
  assert.ok(archive);
  assert.equal(saveLocalLessonDraft({ ...current("最新 A 草稿"), baseVersion: 2 }), true);
  assert.equal(readLocalLessonDraft(ids.session, "D01").draft.text, "最新 A 草稿");
  const restored = readPreservedLessonDrafts(ids.session);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].draft.text, "旧 B 草稿");
  assert.equal(restored[0].baseVersion, 1);
  assert.equal(restored[0].selectedEndpoint, "C");
  assert.deepEqual(restored[0].draft.pairEvents, oldB.draft.pairEvents);
  oldB.draft.text = "随后变化";
  assert.equal(readPreservedLessonDrafts(ids.session)[0].draft.text, "旧 B 草稿");
});

test("backup keys include session, step and version, and stay isolated by account", () => {
  setStorageAccount(ids.course);
  assert.deepEqual(readPreservedLessonDrafts(ids.session), []);
  setStorageAccount(ids.learner);
  assert.equal(readPreservedLessonDrafts(ids.session).length, 1);
  assert.deepEqual(readPreservedLessonDrafts(ids.course), []);
  assert.ok([...values.keys()].some((key) => key.includes(`lesson-preserved:${ids.session}:D01:1:`)));
});

test("backup write failure is explicit and does not overwrite the existing editable draft", () => {
  setStorageAccount(ids.learner);
  const before = readLocalLessonDraft(ids.session, "D01");
  rejectWrites = true;
  assert.equal(preserveLessonDraft(current("需要保留的旧稿")), null);
  rejectWrites = false;
  assert.deepEqual(readLocalLessonDraft(ids.session, "D01"), before);
});

test("an untouched cached empty I01 must follow a newer phone pause containing UV", () => {
  setStorageAccount(ids.learner);
  const desktop = { schema: 2, sessionId: ids.session, stepId: "I01", baseVersion: 7, draft: empty(), baseline: empty(), selectedEndpoint: null, dirty: true };
  assert.equal(saveLocalLessonDraft(desktop), true);
  const loaded = readLocalLessonDraft(ids.session, "I01");
  assert.equal(localLessonDraftState(loaded), "clean");
  assert.equal(loaded.dirty, false, "the writer recomputes dirty instead of trusting the caller flag");
  const phone = { ...empty(), pairs: [{ from: "U", to: "V" }], pairEvents: [{ kind: "add", from: "U", to: "V" }] };
  const restored = resolveLessonCache(loaded, phone, 8);
  assert.equal(restored.needsReview, false);
  assert.deepEqual(restored.draft, phone);
  assert.equal(restored.restoredLocal, false);
});

test("a dirty retained B stays dirty against server A after same-step resume and fresh read", () => {
  setStorageAccount(ids.learner);
  const serverA = { ...empty(), text: "服务端 A" };
  const retainedB = { ...empty(), text: "明确保留 B" };
  assert.equal(saveLocalLessonDraft({ schema: 2, sessionId: ids.session, stepId: "D01", baseVersion: 5, draft: retainedB, baseline: serverA, selectedEndpoint: null }), true);
  const cached = readLocalLessonDraft(ids.session, "D01");
  assert.equal(localLessonDraftState(cached), "dirty");
  const sameVersion = resolveLessonCache(cached, serverA, 5);
  assert.equal(sameVersion.needsReview, false); assert.equal(sameVersion.draft.text, "明确保留 B");
  const changedVersion = resolveLessonCache(cached, serverA, 6);
  assert.equal(changedVersion.needsReview, true); assert.equal(changedVersion.draft.text, "明确保留 B");
});

test("successful submit/pause or a fresh next-step baseline produces a genuinely clean cache", () => {
  setStorageAccount(ids.learner);
  for (const [stepId, saved] of [["D01", { ...empty(), total: 3 }], ["G02", { ...empty(), groupCounts: [{ startId: "A", count: null }, { startId: "B", count: null }] }]]) {
    assert.equal(saveLocalLessonDraft({ schema: 2, sessionId: ids.session, stepId, baseVersion: 10, draft: saved, baseline: saved, selectedEndpoint: null }), true);
    assert.equal(localLessonDraftState(readLocalLessonDraft(ids.session, stepId)), "clean");
  }
  assert.equal(saveLocalLessonDraft({ schema: 2, sessionId: ids.session, stepId: "D02", baseVersion: 11, draft: empty(), baseline: empty(), selectedEndpoint: "E" }), true);
  assert.equal(localLessonDraftState(readLocalLessonDraft(ids.session, "D02")), "dirty", "an unpaired local selection is still unsaved");
});

test("legacy or inconsistent dirty metadata never discards an unknown old draft", () => {
  const legacy = current("旧格式不明草稿");
  assert.equal(localLessonDraftState(legacy), "unknown");
  assert.equal(resolveLessonCache(legacy, empty(), 2).needsReview, true);
  const inconsistent = { ...current("元数据矛盾的草稿"), schema: 2, baseline: empty(), dirty: false };
  assert.equal(localLessonDraftState(inconsistent), "unknown");
  const resolved = resolveLessonCache(inconsistent, empty(), 2);
  assert.equal(resolved.needsReview, true);
  assert.equal(resolved.draft.text, "元数据矛盾的草稿");
});

test("refresh on a later step still exposes earlier dirty drafts without writing another backup", () => {
  values.clear(); setStorageAccount(ids.learner);
  const old = { ...current("D01 尚未提交的 B"), schema: 2, baseline: empty() };
  assert.equal(saveLocalLessonDraft(old), true);
  assert.equal(saveLocalLessonDraft({ schema: 2, sessionId: ids.session, stepId: "D02", baseVersion: 2, draft: empty(), baseline: empty(), selectedEndpoint: null }), true);
  const before = new Map(values);
  rejectWrites = true;
  const recovered = readUnsubmittedLessonDrafts(ids.session, "D02");
  rejectWrites = false;
  assert.equal(recovered.length, 1); assert.equal(recovered[0].stepId, "D01");
  assert.equal(recovered[0].draft.text, "D01 尚未提交的 B");
  assert.deepEqual(values, before, "viewing old drafts must not need a quota-sensitive write");
  assert.equal(readUnsubmittedLessonDrafts(ids.session, "D02")[0].draft.text, "D01 尚未提交的 B");
  assert.equal(readUnsubmittedLessonDrafts(ids.session, null).length, 1, "completed classrooms can still show an old local draft");
});

test("old-step recovery excludes clean and current drafts, includes legacy unknown drafts, and stays account scoped", () => {
  values.clear(); setStorageAccount(ids.learner);
  saveLocalLessonDraft({ schema: 2, sessionId: ids.session, stepId: "D01", baseVersion: 1, draft: empty(), baseline: empty(), selectedEndpoint: null });
  saveLocalLessonDraft({ ...current("当前 D02 草稿"), schema: 2, stepId: "D02", baseline: empty() });
  saveLocalLessonDraft({ ...current("旧格式 D03"), stepId: "D03" });
  assert.deepEqual(readUnsubmittedLessonDrafts(ids.session, "D02").map((draft) => draft.stepId), ["D03"]);
  setStorageAccount(ids.course); assert.deepEqual(readUnsubmittedLessonDrafts(ids.session, "D02"), []);
  setStorageAccount(ids.learner); assert.equal(readUnsubmittedLessonDrafts(ids.session, "D02").length, 1);
});

test("an identical archived copy suppresses duplicate old-step cache display but a changed draft remains visible", () => {
  values.clear(); setStorageAccount(ids.learner);
  const old = { ...current("旧稿 B"), schema: 2, baseline: empty() };
  saveLocalLessonDraft(old); assert.ok(preserveLessonDraft(old));
  assert.equal(readPreservedLessonDrafts(ids.session).length, 1);
  assert.deepEqual(readUnsubmittedLessonDrafts(ids.session, "D02"), []);
  saveLocalLessonDraft({ ...old, draft: { ...old.draft, text: "之后又改过的 B2" } });
  assert.equal(readUnsubmittedLessonDrafts(ids.session, "D02")[0].draft.text, "之后又改过的 B2");
});
