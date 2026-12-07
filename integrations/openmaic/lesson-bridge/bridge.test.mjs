import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStudyCLessonHtml } from "./bridge.mjs";

const source = readFileSync(new URL("../../../server/course-packages/fraction-garden/1/reviewed-reference.html", import.meta.url), "utf8");
const identity = { sessionId: "268e1aea-875e-4a65-8a01-5600001fb73c", nonce: "native-test-nonce-1234" };

test("only the exact reviewed course can use this semantic adapter", () => {
  assert.throws(() => buildStudyCLessonHtml(source + "\n", identity), /pinned/);
  assert.throws(() => buildStudyCLessonHtml(source, { ...identity, nonce: "</script>" }), /identity/);
});
test("native lesson retains original pictures and task renderers, removes local grading and hidden hints", () => {
  const html = buildStudyCLessonHtml(source, identity);
  for (const symbol of ["function gardenDecorSVG()", "function practiceFigureSVG(", "function renderTask()", "function renderTeach()"])
    assert.equal(html.includes(symbol), source.includes(symbol), symbol);
  assert.ok(!html.includes("function gradeTask("));
  assert.ok(!html.includes("const HINTS ="));
  assert.ok(!html.includes("function summarizeTask("));
  assert.ok(!html.includes("correct:d.figure==='A'"));
  assert.ok(!html.includes("本课记录只在当前课堂会话中"));
  assert.ok(html.includes('event.source !== window.parent'));
  assert.ok(html.includes('message.nonce !== config.nonce'));
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new vm.Script(script));
});
