import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { buildStudyCLessonHtml } from "./bridge.mjs";

const source = readFileSync(new URL("../../../server/course-packages/fraction-garden/1/reviewed-reference.html", import.meta.url), "utf8");
const identity = { sessionId: "268e1aea-875e-4a65-8a01-5600001fb73c", nonce: "native-test-nonce-1234" };

test("only the exact reviewed course can use this semantic adapter", () => {
  assert.throws(() => buildStudyCLessonHtml(source + "\n", identity), /pinned/);
  assert.throws(() => buildStudyCLessonHtml(source, { ...identity, nonce: "</script>" }), /identity/);
});
test("additional approved releases use their verified asset hash without weakening the default pin", () => {
  const reviewed = source.replace("一半的菜地，究竟占多少？", "另一节审核课堂");
  const reviewedSha256 = createHash("sha256").update(reviewed).digest("hex");
  assert.throws(() => buildStudyCLessonHtml(reviewed, identity), /pinned/);
  assert.doesNotThrow(() => buildStudyCLessonHtml(reviewed, { ...identity, reviewedSha256 }));
  assert.throws(() => buildStudyCLessonHtml(reviewed + "\n", { ...identity, reviewedSha256 }), /pinned/);
  assert.throws(() => buildStudyCLessonHtml(reviewed, { ...identity, reviewedSha256: "not-a-pin" }), /pinned/);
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

// Exercise the real serialized bridge with a small native-renderer/DOM harness.
// State messages and click/input events take the same paths as the iframe.
function draftHarness({ division, dynamic }) {
  const html = buildStudyCLessonHtml(source, identity);
  const install = html.match(/\(function installBridge\(config\) \{[\s\S]*?\n\}\)\(\{[^\n]+\}\);/)?.[0];
  assert.ok(install);
  const posted = [], rootListeners = {}, windowListeners = {};
  const element = attributes => ({ value: "", disabled: false, getAttribute: key => attributes[key] ?? null,
    hasAttribute: key => Object.hasOwn(attributes, key), matches: () => !!attributes["data-field"], closest() { return this; } });
  const numerator = element({ "data-field": "numerator" }), submit = element({ "data-action": "submit" }), clear = element({ "data-action": "clear" });
  const controls = { innerHTML: "", querySelectorAll: () => [] };
  const root = { addEventListener: (name, fn) => { rootListeners[name] = fn; }, querySelectorAll: () => [numerator, submit, clear], querySelector: () => controls };
  const task = { id: "practice", kind: "area_fraction", draft: {}, submissions: [] };
  const parent = { postMessage: message => posted.push(message) };
  const sandbox = { document: { getElementById: () => root }, window: { parent, addEventListener: (name, fn) => { windowListeners[name] = fn; } },
    crypto: { randomUUID: () => "test-command" }, setTimeout: () => 1, clearTimeout() {},
    state: { phase: "task", tasks: [task], taskIndex: 0, helpPanel: { isOpen: false } }, TASK_DEFS: [{ id: "practice" }],
    currentTask: () => task, emptyDraft: () => ({ figure: null, numerator: "", denominator: "" }),
    app: { innerHTML: "", removeAttribute() {}, querySelector: () => null, querySelectorAll: () => [] }, helpOverlay: null,
    renderTask: () => `<div class="card"><input data-field="numerator" value="${task.draft.numerator ?? ""}"><div class="btn-row"></div></div>`,
    render() { sandbox.rendered = sandbox.renderTask(); numerator.value = sandbox.rendered.match(/data-field="numerator" value="([^"]*)"/)?.[1] ?? ""; },
    publishCurrentState() { sandbox.observation = sandbox.buildObservation(); },
  };
  vm.runInNewContext(install, sandbox);
  const fraction = { numerator: 2, denominator: 3 }, unit = { numerator: 1, denominator: 6 };
  const taskView = { id: "practice", kind: "area_fraction", ...(division ? { mathOperation: "divide" } : {}), wholePortion: fraction, partPortion: unit };
  const capabilities = { canSubmit: true, canNext: false, canRequestHelp: true };
  const session = { id: identity.sessionId, runtime: "mkt-002.classroom.v1", status: "active", version: 1, currentStep: { id: "course:practice", name: "practice", task: taskView },
    adaptation: { path: "standard" }, draft: { revision: 1, answer: { kind: "area_fraction", figureId: "A", numerator: "8", denominator: "2" } }, attempts: [], deliveries: [], capabilities };
  if (dynamic) session.practice = { id: "variant", draft: { revision: 1, answer: { kind: "nested_fraction", referenceId: "vegetable", operation: "divide", numerator: "8", denominator: "2" } }, attempts: [], deliveries: [], capabilities,
    task: { id: "variant", mathOperation: "divide", title: "瓶数", prompt: "分装果汁", wholeLabel: "果汁", answerPrompt: "多少瓶？", groupLabel: "瓶", measurementUnit: "升",
      referenceOptions: [{ id: "vegetable", label: "每瓶量" }], factors: [fraction, unit], operations: ["divide"],
      diagram: { rows: 1, columns: 6, layers: [{ cells: [0, 1, 2, 3] }, { cells: [0] }] } } };
  windowListeners.message({ source: parent, data: { ...identity, protocol: "studyc.openmaic.lesson.v1", type: "studyc:lesson:state", session } });
  return { sandbox, numerator, submit, posted, clickClear: () => rootListeners.click({ target: clear }),
    type: value => { numerator.value = value; rootListeners.input({ target: numerator }); } };
}

for (const dynamic of [false, true]) test(`${dynamic ? "dynamic" : "original"} division restores non-integer drafts without treating a numerator as a count`, () => {
  const h = draftHarness({ division: true, dynamic });
  assert.match(h.sandbox.rendered, /已保存的草稿是 8\/2/);
  assert.equal(h.numerator.value, ""); assert.equal(h.numerator.disabled, true); assert.equal(h.submit.disabled, true);
  assert.equal(h.sandbox.observation.state.currentTask.draftAnswer.denominator, "2");
  h.clickClear();
  assert.doesNotMatch(h.sandbox.rendered, /data-division-draft-warning/);
  assert.equal(h.numerator.disabled, false);
  const draft = h.posted.filter(m => m.type === "studyc:lesson:draft").at(-1).answer;
  assert.equal(draft.numerator, ""); assert.equal(draft.denominator, "1");
  h.type("4");
  const edited = h.posted.filter(m => m.type === "studyc:lesson:draft").at(-1).answer;
  assert.equal(edited.numerator, "4"); assert.equal(edited.denominator, "1");
});

test("multiplication retains equivalent fraction drafts and their normal fields", () => {
  const h = draftHarness({ division: false, dynamic: false });
  assert.doesNotMatch(h.sandbox.rendered, /data-division-draft-warning/);
  assert.equal(h.numerator.value, "8"); assert.equal(h.numerator.disabled, false); assert.equal(h.submit.disabled, false);
  assert.equal(h.sandbox.observation.state.currentTask.draftAnswer.denominator, "2");
});
