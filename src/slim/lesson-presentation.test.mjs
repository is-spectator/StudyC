import test from "node:test";
import assert from "node:assert/strict";
import { hasGroupingRecord, lessonBodyVisible, lessonDeliveryStatus, lessonEventLabel, pairEditorIsPrimary, sameStepResumeDraft, staleDraftReceiptNeedsReview } from "./lesson-presentation.ts";
import { sameLessonDraft } from "./lesson-draft.ts";
import { empty } from "./lesson-test-fixtures.mjs";

test("issued help and feedback are never labelled as confirmed display", () => {
  assert.equal(lessonEventLabel("help_issued"), "帮助已发出，显示尚未确认");
  assert.equal(lessonEventLabel("grading_feedback_issued"), "作答反馈已发出，显示尚未确认");
  assert.equal(lessonEventLabel("help_acknowledged"), "帮助内容已显示");
  assert.match(lessonDeliveryStatus("issued"), /尚未确认/);
  assert.doesNotMatch(lessonDeliveryStatus("issued"), /已显示/);
  assert.match(lessonDeliveryStatus("acknowledged"), /已显示/);
});

test("actual durable event kinds have distinct parent-readable meanings", () => {
  assert.equal(lessonEventLabel("answer_submitted"), "保存作答");
  assert.equal(lessonEventLabel("step_skipped"), "暂放本步，保留已有记录");
  assert.equal(lessonEventLabel("step_presented"), "当前任务已准备");
  assert.equal(lessonEventLabel("adult_help_reported"), "家长报告了实际帮助");
  assert.doesNotMatch(lessonEventLabel("adult_help_reported"), /已显示/);
  assert.equal(lessonEventLabel("future_unknown_event"), "课堂记录");
});

const visible = { visibility: "visible", hidden: false, viewportWidth: 390, viewportHeight: 844, rect: { left: 20, right: 370, top: 100, bottom: 500, width: 350, height: 400 } };
test("ACK requires visible body text in the viewport and rechecking after backgrounding", () => {
  assert.equal(lessonBodyVisible(visible), true);
  assert.equal(lessonBodyVisible({ ...visible, visibility: "hidden" }), false);
  assert.equal(lessonBodyVisible({ ...visible, hidden: true }), false);
  assert.equal(lessonBodyVisible({ ...visible, rect: { ...visible.rect, top: 850, bottom: 1250 } }), false);
  assert.equal(lessonBodyVisible({ ...visible, rect: { ...visible.rect, top: -500, bottom: -100 } }), false);
  assert.equal(lessonBodyVisible({ ...visible, rect: { ...visible.rect, left: 400, right: 750 } }), false);
  assert.equal(lessonBodyVisible({ ...visible, rect: { ...visible.rect, height: 0, bottom: 100 } }), false);
});
test("a heading or a few pixels of the body are insufficient, but a visible line can be acknowledged", () => {
  assert.equal(lessonBodyVisible({ ...visible, rect: { ...visible.rect, top: 830, bottom: 1230 } }), false);
  assert.equal(lessonBodyVisible({ ...visible, rect: { ...visible.rect, top: 820, bottom: 1220 } }), true);
});

test("grouping and explanation do not require exhaustive pair clicking", () => {
  assert.equal(pairEditorIsPrimary({ responseKind: "enumeration" }), true);
  assert.equal(pairEditorIsPrimary({ responseKind: "grouping" }), false);
  assert.equal(pairEditorIsPrimary({ responseKind: "explanation" }), false);
  assert.equal(hasGroupingRecord({ ...empty(), groupCounts: [{ startId: "A", count: null }] }), false);
  assert.equal(hasGroupingRecord({ ...empty(), groupCounts: [{ startId: "A", count: 0 }] }), true);
  assert.equal(hasGroupingRecord({ ...empty(), total: 0 }), true);
});

test("resume preserves the explicitly retained B draft when another window paused with A", () => {
  const serverA = { ...empty(), text: "窗口二暂停时的 A 草稿", total: 3 };
  const retainedB = { ...empty(), text: "明确保留的 B 草稿", total: 5, pairs: [{ from: "B", to: "A" }], pairEvents: [{ kind: "add", from: "B", to: "A" }] };
  const resumed = sameStepResumeDraft(retainedB, "C", serverA);
  assert.deepEqual(resumed.draft, retainedB);
  assert.deepEqual(resumed.baseline, serverA);
  assert.equal(resumed.selectedEndpoint, "C");
  assert.equal(sameLessonDraft(resumed.draft, resumed.baseline), false);
  resumed.draft.text = "继续编辑";
  assert.equal(retainedB.text, "明确保留的 B 草稿");
  assert.equal(serverA.text, "窗口二暂停时的 A 草稿");
});

test("a successful old pause/submit receipt cannot overwrite a newer same-step draft", () => {
  const originalA = { ...empty(), text: "原请求 A" }, latestB = { ...empty(), text: "后来保存的 B" };
  const base = { clientRequestId: "55555555-5555-4555-8555-555555555555", expectedVersion: 3, stepId: "D01" };
  assert.equal(staleDraftReceiptNeedsReview({ ...base, action: "pause", draft: originalA }, 4, 5, latestB), true);
  assert.equal(staleDraftReceiptNeedsReview({ ...base, action: "submit", answer: originalA }, 4, 5, latestB), true);
  assert.equal(staleDraftReceiptNeedsReview({ ...base, action: "submit", answer: originalA }, 4, 4, originalA), false);
  assert.equal(staleDraftReceiptNeedsReview({ ...base, action: "submit", answer: originalA }, 4, 5, originalA), false);
  assert.equal(staleDraftReceiptNeedsReview({ ...base, action: "resume" }, 4, 5, latestB), false, "same-step resume retains the explicitly chosen local draft");
});
