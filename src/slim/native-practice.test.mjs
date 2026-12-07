import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createReviewedClassroomApi, parseReviewedResult, parseReviewedSession, validPracticeDraft, validReviewedAction } from "./reviewed-classroom-api.ts";
import { isNativeLessonAction, isNativeLessonDraft, NATIVE_LESSON_PROTOCOL } from "./native-openmaic-protocol.ts";
import { activeDraft, restoreNativeDraft, saveNativeDraft } from "./native-practice-local.ts";
import { setStorageAccount } from "../lib/account-storage.ts";
const opening = JSON.parse(readFileSync(new URL("./fixtures/reviewed-classroom-opening.json", import.meta.url), "utf8"));
const practice = JSON.parse(readFileSync(new URL("./fixtures/reviewed-practice.json", import.meta.url), "utf8"));
const generatedPractice = JSON.parse(readFileSync(new URL("./fixtures/generated-practice.json", import.meta.url), "utf8"));
const original = { ...opening, version: 6, stepIndex: 3, practice: null, currentStep: { id: "fraction-garden:practice", name: "practice", phase: "tasks", title: opening.title,
  task: { id: "practice", title: "原题", prompt: "蔬菜地的一半", kind: "area_fraction", wholePortion: { numerator: 2, denominator: 3 }, partPortion: { numerator: 1, denominator: 2 },
    diagram: { rows: 2, columns: 3, indexing: "row_major", baseCells: [0, 1, 3, 4], figures: [{ id: "A", label: "图A", selectedCells: [0, 1] }, { id: "B", label: "图B", selectedCells: [0, 1, 3, 4] }, { id: "C", label: "图C", selectedCells: [0, 1, 2] }] } } },
  draft: { revision: 2, answer: { kind: "area_fraction", figureId: "A", numerator: "1", denominator: "3" } } };
const variant = { ...original, version: 7, practice };
const answer = { kind: "nested_fraction", referenceId: "tomato", operation: "multiply", numerator: "1", denominator: "4" };
const command = action => ({ clientRequestId: randomUUID(), expectedVersion: 7, stepId: original.currentStep.id, action, practiceId: practice.id, draftRevision: 0 });

test("native practice projection validates separately and does not replace the original answer", () => {
  const s = parseReviewedSession(variant);
  assert.equal(s.draft.answer.denominator, "3"); assert.equal(s.practice.draft.answer, null);
  assert.equal(s.practice.task.factors.length, 3); assert.equal(activeDraft(s).revision, 0);
  for (const mutate of [v => v.practice.expectedReference = "tomato", v => v.practice.sourceStepId = "other", v => v.practice.task.diagram.layers[0].cells.push(999), v => v.practice.task.factors[0].numerator = 100]) {
    const v = structuredClone(variant); mutate(v); assert.throws(() => parseReviewedSession(v));
  }
});
test("dynamic themes and guided presentation remain public data with no answers or private rationale", () => {
  const dynamic = { ...structuredClone(variant), practice: structuredClone(generatedPractice) };
  const parsed = parseReviewedSession(dynamic);
  assert.equal(parsed.practice.direction, "adapt");
  assert.equal(parsed.practice.task.presentation.mode, "guided");
  assert.equal(parsed.practice.draft.answer, null);
  assert.equal(parsed.practice.task.wholeLabel, "整张彩纸");
  for (const mutate of [v => v.practice.task.presentation.reason = "private learner rationale", v => v.practice.task.presentation.focus = "mastered", v => v.practice.task.presentation.mode = "autofill", v => delete v.practice.task.presentation, v => v.practice.task.answer = { numerator: 1, denominator: 4 }]) {
    const value = structuredClone(dynamic); mutate(value); assert.throws(() => parseReviewedSession(value));
  }
});
test("variable diagrams must preserve each fraction and strict nesting without painting the final answer", () => {
  const dynamic = structuredClone(variant);
  Object.assign(dynamic.practice.task, {
    factors: [{ numerator: 3, denominator: 5, label: "蓝色部分占整张纸" }, { numerator: 1, denominator: 2, label: "贴纸部分占蓝色部分" }, { numerator: 2, denominator: 3, label: "星星占贴纸部分" }],
    diagram: { rows: 6, columns: 5, layers: [
      { id: "vegetable", label: "蓝色部分", cells: Array.from({ length: 30 }, (_, i) => i).filter(i => i % 5 < 3) },
      { id: "tomato", label: "贴纸部分", cells: Array.from({ length: 15 }, (_, i) => i).filter(i => i % 5 < 3) },
    ] },
  });
  assert.equal(parseReviewedSession(dynamic).practice.task.diagram.columns, 5);
  for (const mutate of [
    v => v.practice.task.diagram.layers[1].cells[0] = 4,
    v => v.practice.task.diagram.layers[0].cells.pop(),
    v => v.practice.task.diagram.layers.push({ id: "answer", label: "最终答案", cells: [0, 1, 2, 5, 6, 7] }),
    v => v.practice.task.diagram.layers[1].id = v.practice.task.diagram.layers[0].id,
  ]) { const value = structuredClone(dynamic); mutate(value); assert.throws(() => parseReviewedSession(value)); }
});
test("new answers require scoped practice commands; the old grader contract rejects them", () => {
  assert.equal(validPracticeDraft(answer), true);
  assert.equal(validReviewedAction({ ...command("practice_submit"), answer, adultHelp: "none" }), true);
  const old = { ...command("submit"), answer }; delete old.practiceId; assert.equal(validReviewedAction(old), false);
  for (const value of [{ ...command("practice_submit"), answer, practiceId: null }, { ...command("practice_submit"), answer: original.draft.answer }, { ...command("practice_save_draft"), answer, adultHelp: "none" }]) assert.equal(validReviewedAction(value), false);
});
test("native messages keep original and extra-practice draft identities distinct", () => {
  const m = { protocol: NATIVE_LESSON_PROTOCOL, type: "studyc:lesson:action", sessionId: original.id, nonce: "b".repeat(64), requestId: randomUUID(), action: "practice_submit",
    expectedVersion: 7, stepId: original.currentStep.id, practiceId: practice.id, draftRevision: 0, answer, edited: true, adultHelp: "unknown" };
  assert.equal(isNativeLessonAction(m), true);
  assert.equal(isNativeLessonAction({ ...m, action: "submit" }), false);
  assert.equal(isNativeLessonAction({ ...m, practiceId: null }), false);
  const d = { ...m, type: "studyc:lesson:draft" }; delete d.action; delete d.requestId; delete d.adultHelp;
  assert.equal(isNativeLessonDraft(d), true); assert.equal(isNativeLessonDraft({ ...d, practiceId: null }), false);
});
test("unchanged difficulty receipts are accepted only for explicit select_practice and use its endpoint", async () => {
  const input = { ...command("select_practice"), direction: "harder" };
  const r = { session: variant, receipt: { clientRequestId: input.clientRequestId, action: input.action, sessionVersion: 7, appliedAt: opening.updatedAt }, replayed: false, changed: false, reason: "已经是当前最高挑战级别。" };
  assert.equal(parseReviewedResult(r, variant.id, input).changed, false);
  const api = createReviewedClassroomApi(async (path, options) => { assert.ok(path.endsWith("/native-practice")); assert.equal(Object.hasOwn(options.body, "action"), false); assert.equal(options.body.practiceId, practice.id); return r; });
  await api.act(variant.id, input);
  assert.throws(() => parseReviewedResult({ ...r, receipt: { ...r.receipt, action: "practice_save_draft" } }, variant.id, { ...command("practice_save_draft"), answer }));
});
const storage = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k), key: i => [...storage.keys()][i] ?? null, get length() { return storage.size; } } });
test("refresh, another variant, return-original and account switching preserve isolated raw drafts", () => {
  setStorageAccount("a1111111-1111-4111-8111-111111111111");
  const oldDraft = { ...original.draft.answer, denominator: "03" };
  assert.equal(saveNativeDraft(original, oldDraft, true), true);
  assert.equal(saveNativeDraft(variant, answer, true), true);
  assert.deepEqual(restoreNativeDraft(variant).answer, answer);
  assert.deepEqual(restoreNativeDraft(original).answer, oldDraft);
  assert.equal(saveNativeDraft(original, answer, true), false);
  assert.equal(saveNativeDraft(variant, original.draft.answer, true), false);
  const another = { ...variant, practice: { ...practice, id: randomUUID() } };
  assert.equal(restoreNativeDraft(another).answer, null);
  setStorageAccount("b2222222-2222-4222-8222-222222222222");
  assert.equal(restoreNativeDraft(variant).answer, null);
  setStorageAccount("a1111111-1111-4111-8111-111111111111");
  assert.deepEqual(restoreNativeDraft(variant).answer, answer);
  const saved = { ...variant, version: 8, practice: { ...practice, draft: { revision: 1, answer } } };
  assert.equal(restoreNativeDraft(saved).edited, false);
});
