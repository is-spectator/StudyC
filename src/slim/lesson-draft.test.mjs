import test from "node:test";
import assert from "node:assert/strict";
import { addLessonPair, removeLessonPair, emptyLessonDraft, initialLessonDraft, draftForStep, wholeAnswer } from "./lesson-draft.ts";
import { session, step, empty, attempt } from "./lesson-test-fixtures.mjs";

test("the editor preserves AB/BA and duplicate additions without changing first evidence", () => {
  const initial = emptyLessonDraft();
  let draft = addLessonPair(initial, "A", "B"); draft = addLessonPair(draft, "B", "A"); draft = addLessonPair(draft, "A", "B");
  draft = removeLessonPair(draft, 1);
  assert.deepEqual(draft.pairs, [{ from: "A", to: "B" }, { from: "A", to: "B" }]);
  assert.deepEqual(draft.pairEvents.map((event) => `${event.kind}:${event.from}${event.to}`), ["add:AB", "add:BA", "add:AB", "remove:BA"]);
  assert.deepEqual(initial.pairs, []); assert.equal(initial.adultHelp, "unknown");
});

test("only an explicit scaffold creates group rows; an independent new task gets no hidden grouping strategy", () => {
  const independent = { ...step(), id: "I01", questionId: "I01", responseKind: "enumeration" };
  assert.deepEqual(draftForStep(independent).groupCounts, []);
  const teaching = { ...step(), id: "G02", questionId: "G02", responseKind: "grouping", scaffold: { type: "group_table", startLabels: ["A", "B"] } };
  assert.deepEqual(draftForStep(teaching).groupCounts, [{ startId: "A", count: null }, { startId: "B", count: null }]);
});

test("saved pause drafts take priority and corrections retain the child's last own answer", () => {
  const paused = { ...empty(), text: "还没有做完", total: 5 };
  assert.deepEqual(initialLessonDraft(session({ draft: paused, status: "paused" })), paused);
  assert.equal(initialLessonDraft(session({ attempts: [attempt({ response: { ...empty(), total: 5 } })] })).total, 5);
  assert.equal(initialLessonDraft(session({ currentStep: { ...step(), id: "D02", questionId: "D02" }, attempts: [attempt()] })).total, null);
});

test("blank totals remain unobserved, explicit zero is preserved and invalid counts are not invented", () => {
  assert.equal(wholeAnswer(""), null); assert.equal(wholeAnswer("0"), 0); assert.equal(wholeAnswer("15"), 15);
  for (const value of ["-1", "1.5", "1e2", "10001"]) assert.equal(wholeAnswer(value), null);
});
