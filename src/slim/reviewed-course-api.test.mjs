import test from "node:test";
import assert from "node:assert/strict";
import { authApi, AuthApiError } from "../auth/api.ts";
import { createReviewedCourseApi, parseParentCourse } from "./reviewed-course-api.ts";

const set = "11111111-1111-4111-8111-111111111111", courseId = "22222222-2222-4222-8222-222222222222", learnerId = "33333333-3333-4333-8333-333333333333", requestId = "44444444-4444-4444-8444-444444444444";
const root = `/v1/study/sets/${set}/courses`;
const recommended = ["D01", "D02", "G02", "G03", "G04", "I01", "I03"];
const questions = ["D01", "D02", "D03", "D04", "G01", "G02", "G03", "G04", "G05", "G06", "I01", "I02", "I03", "I04", "R01", "R02"];
const graph = (labels, orientation = "horizontal") => ({ orientation, positions: labels.map((label, index) => ({ id: label, label, offset: index / (labels.length - 1) })) });
function figureFields(questionId) {
  const usesPreviousGraph = ["I03", "I04"].includes(questionId);
  let diagram = ["G05", "I03", "I04"].includes(questionId) ? null : graph(["A", "B", "C"]);
  if (questionId === "G02") diagram = graph(["A", "B", "C", "D"]);
  if (questionId === "G04") diagram = graph("ABCDEFGHIJK".split(""));
  return { graph: diagram, scaffold: ["G02", "G04"].includes(questionId) ? { type: "group_table", startLabels: diagram.positions.slice(0, -1).map((position) => position.label) } : null, usesPreviousGraph };
}
function course(changes = {}) {
  return {
    id: courseId, version: 1, learnerId, learnerCardVersion: 2, title: "线段计数样板课", templateId: "segment-counting-v1", sourceKind: "reviewed_template", status: "draft", createdAt: "2026-12-03T01:00:00.000Z", confirmedAt: null,
    preview: {
      goal: "找全线段并展示不重不漏的过程", prerequisites: ["能辨认标记位置"], estimatedMinutes: 15, adultSupport: ["按需要逐字读题，记录实际帮助"], adaptationNote: "标准审核样板，尚未自动个性化，可拆开完成", recommendedQuestionIds: [...recommended],
      steps: questions.map((questionId) => ({ id: questionId, questionId, title: `任务 ${questionId}`, kind: "teaching", usage: recommended.includes(questionId) ? "core" : questionId === "I02" ? "alternative" : questionId.startsWith("R") ? "followup" : "support", contextQuestionIds: ["I03", "I04"].includes(questionId) ? ["I01", "I02"] : [], ...figureFields(questionId), childPrompt: `学生题干 ${questionId}`, parentScript: `家长参与台词 ${questionId}`, reason: `选用条件 ${questionId}` })),
    }, ...changes,
  };
}
const confirmed = () => course({ status: "confirmed", confirmedAt: "2026-12-03T01:05:00.000Z" });
const summary = () => { const { preview, ...value } = course(); return value; };

test("parent preview keeps all reviewed activity text and structured core/context metadata", () => {
  const result = parseParentCourse(course(), courseId);
  assert.equal(result.preview.steps.length, 16);
  assert.deepEqual(result.preview.recommendedQuestionIds, recommended);
  assert.equal(result.preview.steps.find((step) => step.questionId === "G05").parentScript, "家长参与台词 G05");
  assert.deepEqual(result.preview.steps.find((step) => step.questionId === "I04").contextQuestionIds, ["I01", "I02"]);
  assert.equal(result.preview.steps.filter((step) => step.usage === "core").length, 7);
});

test("an incomplete, incorrectly scoped or generated course cannot become a successful reviewed preview", () => {
  for (const changes of [
    { id: learnerId }, { learnerId: "not-an-id" }, { version: 2 }, { sourceKind: "generated" },
    { templateId: "another-template" }, { learnerCardVersion: 0 }, { status: "confirmed" },
    { confirmedAt: "2026-12-03T01:05:00.000Z" }, { createdAt: "invalid" },
  ]) assert.throws(() => parseParentCourse(course(changes), courseId), { code: "invalid_response" });
  const missing = course(); delete missing.preview;
  assert.throws(() => parseParentCourse(missing), { code: "invalid_response" });
});

test("missing content, duplicate steps and teacher cases are rejected", () => {
  for (const change of [
    (value) => value.preview.steps.pop(),
    (value) => { value.preview.steps[0].parentScript = ""; },
    (value) => { value.preview.steps[1].id = value.preview.steps[0].id; },
    (value) => { value.preview.steps[1].questionId = value.preview.steps[0].questionId; },
    (value) => { value.preview.steps[0].questionId = "X01"; },
    (value) => { value.preview.steps[0].kind = "teacher_case"; },
    (value) => { value.preview.steps[0].graph = null; },
    (value) => { value.preview.steps.find((step) => step.questionId === "G04").scaffold = null; },
  ]) {
    const value = course(); change(value);
    assert.throws(() => parseParentCourse(value), { code: "invalid_response" });
  }
});

test("core selection and same-graph dependencies must be explicit and internally consistent", () => {
  for (const change of [
    (value) => { delete value.preview.recommendedQuestionIds; },
    (value) => value.preview.recommendedQuestionIds.push("I02"),
    (value) => value.preview.recommendedQuestionIds.push("I01"),
    (value) => { value.preview.steps[0].usage = "optional"; },
    (value) => { value.preview.steps.find((step) => step.questionId === "I04").contextQuestionIds = []; },
    (value) => { value.preview.steps[0].contextQuestionIds = ["I01"]; },
    (value) => { value.preview.steps.find((step) => step.questionId === "I04").usesPreviousGraph = false; },
    (value) => { value.preview.steps.find((step) => step.questionId === "G04").scaffold.startLabels = ["不存在的位置"]; },
  ]) {
    const value = course(); change(value);
    assert.throws(() => parseParentCourse(value), { code: "invalid_response" });
  }
});

test("list, create, detail and confirm stay on authenticated no-store course endpoints", async () => {
  const calls = [];
  const api = createReviewedCourseApi((path, options) => authApi(path, options, async (url, init) => {
    calls.push({ path: url, method: init.method, body: init.body });
    assert.equal(init.cache, "no-store"); assert.equal(init.credentials, "same-origin");
    if (url.endsWith("/confirm")) return Response.json({ course: confirmed(), replayed: false });
    if (init.method === "POST") return Response.json({ course: course(), replayed: false });
    return Response.json(url === root ? { items: [summary()] } : { course: course() });
  }), set);
  assert.equal((await api.list())[0].id, courseId);
  assert.equal((await api.detail(courseId)).preview.steps.length, 16);
  const input = { clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 2 };
  assert.equal((await api.create(input)).status, "draft");
  assert.equal((await api.confirm(courseId, { clientRequestId: requestId, expectedVersion: 1 })).version, 1);
  assert.deepEqual(calls, [
    { path: root, method: "GET", body: undefined },
    { path: `${root}/${courseId}`, method: "GET", body: undefined },
    { path: root, method: "POST", body: JSON.stringify(input) },
    { path: `${root}/${courseId}/confirm`, method: "POST", body: JSON.stringify({ clientRequestId: requestId, expectedVersion: 1 }) },
  ]);
});

test("creation and confirmation retries retain the caller's same immutable intent", async () => {
  const calls = [];
  const api = createReviewedCourseApi(async (path, options) => {
    calls.push([path, structuredClone(options.body)]);
    return { course: path.endsWith("/confirm") ? confirmed() : course(), replayed: calls.length > 1 };
  }, set);
  const creation = { clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 2 };
  const confirmation = { clientRequestId: requestId, expectedVersion: 1 };
  await api.create(creation); await api.create(creation);
  await api.confirm(courseId, confirmation); await api.confirm(courseId, confirmation);
  assert.deepEqual(calls[0], calls[1]); assert.deepEqual(calls[2], calls[3]);
});

test("invalid paths and mutation fields fail locally before transport", async () => {
  assert.throws(() => createReviewedCourseApi(async () => {}, "../outside"), { code: "invalid_request" });
  const api = createReviewedCourseApi(async () => assert.fail("invalid input reached network"), set);
  await assert.rejects(api.detail(`${courseId}?extra=1`), { code: "invalid_request" });
  await assert.rejects(api.create({ clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 0 }), { code: "invalid_request" });
  await assert.rejects(api.create({ clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 2, inferredSkill: "mastered" }), { code: "invalid_request" });
  await assert.rejects(api.confirm(courseId, { clientRequestId: requestId, expectedVersion: 2 }), { code: "invalid_request" });
});

test("list duplication, incorrect mutation results and mismatched snapshot versions are rejected", async () => {
  await assert.rejects(createReviewedCourseApi(async () => ({ items: [summary(), summary()] }), set).list(), { code: "invalid_response" });
  await assert.rejects(createReviewedCourseApi(async () => ({ course: course(), replayed: false }), set).create({ clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 3 }), { code: "invalid_response" });
  await assert.rejects(createReviewedCourseApi(async () => ({ course: course(), replayed: false }), set).confirm(courseId, { clientRequestId: requestId, expectedVersion: 1 }), { code: "invalid_response" });
});

test("conflicts and interrupted responses never cause automatic writes or publish late data", async () => {
  let count = 0;
  const api = createReviewedCourseApi(async () => { count += 1; throw new AuthApiError("version_conflict", "请重新核对", 409); }, set);
  await assert.rejects(api.create({ clientRequestId: requestId, templateId: "segment-counting-v1", expectedLearnerVersion: 2 }), { status: 409 });
  assert.equal(count, 1);
  const controller = new AbortController();
  const late = createReviewedCourseApi(async () => { controller.abort(); return { course: course() }; }, set);
  await assert.rejects(late.detail(courseId, controller.signal), { name: "AbortError" });
  const unused = createReviewedCourseApi(async () => assert.fail("cancelled request reached transport"), set);
  await assert.rejects(unused.list(controller.signal), { name: "AbortError" });
});
