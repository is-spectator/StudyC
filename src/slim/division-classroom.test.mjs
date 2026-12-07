import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseReviewedSession } from "./reviewed-classroom-api.ts";
const opening = JSON.parse(readFileSync(new URL("./fixtures/reviewed-classroom-opening.json", import.meta.url), "utf8"));
const oldPractice = JSON.parse(readFileSync(new URL("./fixtures/generated-practice.json", import.meta.url), "utf8"));
function original() {
  return { ...structuredClone(opening), courseId: "fraction-bottles", title: "果汁能装几瓶？", stepIndex: 3,
    source: { ...opening.source, courseId: "fraction-bottles", releaseId: "fraction-bottles-v1" },
    currentStep: { id: "fraction-bottles:practice", name: "practice", phase: "tasks", title: "找每瓶量",
      task: { id: "practice", title: "每瓶装多少", prompt: "总量2/3升，每瓶1/6升，能装几瓶？", kind: "area_fraction", mathOperation: "divide",
        wholePortion: { numerator: 2, denominator: 3 }, partPortion: { numerator: 1, denominator: 6 },
        diagram: { rows: 1, columns: 6, indexing: "row_major", baseCells: [0, 1, 2, 3], figures: [
          { id: "A", label: "图A", selectedCells: [0] }, { id: "B", label: "图B", selectedCells: [0, 1] }, { id: "C", label: "图C", selectedCells: [0, 1, 2, 3] },
        ] } } } };
}
function dynamic() {
  const session = original();
  const practice = { ...structuredClone(oldPractice), sourceStepId: session.currentStep.id,
    source: { ...oldPractice.source, version: 3, graderVersion: "reviewed-division-fraction.v1" },
    task: { ...oldPractice.task, mathOperation: "divide", measurementUnit: "升", groupLabel: "瓶", wholeLabel: "果汁",
      title: "果汁分瓶", prompt: "5/6升果汁，每瓶装1/6升。能装几瓶？", answerPrompt: "一共能装多少瓶？",
      factors: [{ numerator: 5, denominator: 6, label: "果汁总量" }, { numerator: 1, denominator: 6, label: "每瓶果汁" }],
      referencePrompt: "每瓶装的量是哪一个？", referenceOptions: [{ id: "whole", label: "5/6升" }, { id: "vegetable", label: "1/6升" }, { id: "tomato", label: "要找的瓶数" }],
      diagram: { rows: 1, columns: 6, layers: [{ id: "total", label: "果汁总量", cells: [0, 1, 2, 3, 4] }, { id: "unit", label: "每瓶果汁", cells: [0] }] } },
  };
  return { ...session, practice };
}
test("division course quantities preserve the original response contract and semantic marker", () => {
  const session = original();
  session.draft = { revision: 1, answer: { kind: "area_fraction", figureId: "A", numerator: "4", denominator: "1" } };
  assert.equal(parseReviewedSession(session).currentStep.task.mathOperation, "divide");
  assert.equal(parseReviewedSession(session).draft.answer.denominator, "1");
  const teach = { ...original(), stepIndex: 2, currentStep: { id: "fraction-bottles:teaching", name: "teaching", phase: "teaching", title: "总量与每份量",
    teaching: { example: { wholePortion: { numerator: 3, denominator: 4 }, partPortion: { numerator: 1, denominator: 8 }, mathOperation: "divide" }, text: ["用每瓶量去量总量。"] } } };
  assert.equal(parseReviewedSession(teach).currentStep.teaching.example.mathOperation, "divide");
  teach.currentStep.teaching.example.mathOperation = "multiply"; assert.throws(() => parseReviewedSession(teach));
});
test("division generated practice has two same-unit bars, integer groups and a separate grader", () => {
  const parsed = parseReviewedSession(dynamic());
  assert.equal(parsed.practice.source.version, 3);
  assert.equal(parsed.practice.task.diagram.layers.length, 2);
  for (const mutate of [
    v => v.practice.source.version = 2,
    v => v.practice.source.graderVersion = "reviewed-nested-fraction.v1",
    v => delete v.practice.task.mathOperation,
    v => v.practice.task.measurementUnit = "平方米",
    v => v.practice.task.groupLabel = "段",
    v => v.practice.task.diagram.layers[1].cells.push(1),
    v => v.practice.task.diagram.layers[1].id = "answer",
    v => v.practice.task.factors[1].numerator = 2,
  ]) { const invalid = dynamic(); mutate(invalid); assert.throws(() => parseReviewedSession(invalid)); }
});
