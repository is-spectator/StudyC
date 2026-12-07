import test from "node:test";
import assert from "node:assert/strict";
import { createCourseCatalogApi, parseCatalogCourse, parseCatalogSession, validCatalogStart } from "./course-catalog-api.ts";
import { cmCourse, cmIds, cmReceipt, cmSession } from "./course-market-fixtures.mjs";
import { catalogReviewedCourse, catalogSummary, reviewedOpening } from "./course-catalog-fixtures.mjs";
const course = catalogReviewedCourse();
const start = { runtime: "reviewed_market", input: { clientRequestId: cmIds.request, source: course.source } };
const result = (patch = {}) => ({ session: reviewedOpening(), receipt: { ...cmReceipt("start", 1), appliedAt: reviewedOpening().createdAt }, replayed: false, ...patch });

test("mixed catalog uses explicit runtime wrappers, keeps four-course contracts, and features native courses", async () => {
  const old = { runtime: "legacy", course: cmCourse() }, native = { runtime: "reviewed_market", course };
  assert.deepEqual(parseCatalogCourse(old), old); assert.deepEqual(parseCatalogCourse(native), native);
  for (const value of [course, { runtime: "legacy", course }, { runtime: "reviewed_market", course: cmCourse() }, { ...native, html: "unsafe" }]) assert.throws(() => parseCatalogCourse(value));
  const calls = [];
  const api = createCourseCatalogApi(async path => { calls.push(path); return { items: [old, native] }; });
  assert.equal((await api.list())[0].runtime, "reviewed_market"); assert.deepEqual(calls, ["/v1/study/course-market?runtime=all"]);
  await assert.rejects(createCourseCatalogApi(async () => ({ items: [native, native] })).list());
});
test("native details validate the selected published identity; legacy detail transport stays unchanged", async () => {
  const oldDetail = { ...cmCourse(), objectives: ["比较数量"], prerequisites: [], selfLearningBoundary: "可以尝试", stepPreviews: [{ id: "compare-quantities-v1:try", title: "试一试", phase: "practice" }] };
  const api = createCourseCatalogApi(async path => path.endsWith("fraction-garden") ? { runtime: "reviewed_market", course } : { course: oldDetail });
  assert.deepEqual(await api.detail("fraction-garden"), { runtime: "reviewed_market", course });
  assert.equal((await api.detail(cmCourse().id)).runtime, "legacy");
  await assert.rejects(api.detail("../fraction-garden"));
  await assert.rejects(createCourseCatalogApi(async () => ({ runtime: "reviewed_market", course })).detail("other-course"));
});
test("unified summaries include active, paused, completed and material lessons without private evidence", async () => {
  const first = catalogSummary("reviewed_market", { status: "paused", updatedAt: "2026-12-07T01:00:00.000Z" });
  const old = catalogSummary("legacy");
  const completed = catalogSummary("reviewed_market", { id: cmIds.other, status: "completed", stepIndex: 6, completedAt: "2026-12-06T01:00:00.000Z", updatedAt: "2026-12-06T01:00:00.000Z" });
  const api = createCourseCatalogApi(async path => { assert.equal(path, "/v1/study/classroom-sessions?runtime=all"); return { items: [old, completed, first] }; });
  assert.deepEqual((await api.sessions()).map(s => s.id), [first.id, completed.id, old.id]);
  assert.equal(parseCatalogSession({ ...old, courseId: "material-" + cmIds.request }).runtime, "legacy");
  for (const patch of [{ attempts: [] }, { learnerId: cmIds.user }, { status: "completed" }, { status: "active", stepIndex: 6 }, { runtime: "other" }, { id: "invalid" }, { stepCount: 0 }]) assert.throws(() => parseCatalogSession({ ...first, ...patch }));
});
test("applying native courses sends a source and verifies receipts instead of using legacy courseId", async () => {
  assert.equal(validCatalogStart(start), true);
  assert.equal(validCatalogStart({ runtime: "legacy", input: { clientRequestId: cmIds.request, courseId: "fraction-garden" } }), false);
  const requests = [];
  const api = createCourseCatalogApi(async (path, options) => { requests.push({ path, options }); return result(); });
  assert.equal((await api.start(start)).session.id, reviewedOpening().id);
  assert.equal(requests[0].path, "/v1/study/classroom-sessions"); assert.deepEqual(requests[0].options.body, start.input); assert.equal("courseId" in requests[0].options.body, false);
  for (const value of [result({ receipt: cmReceipt("submit", 1) }), result({ receipt: { ...cmReceipt("start", 1), clientRequestId: cmIds.other } }), result({ session: { ...reviewedOpening(), source: { ...reviewedOpening().source, contentSha256: "a".repeat(64) } } })])
    await assert.rejects(createCourseCatalogApi(async () => value).start(start));
  const other = { ...start, input: { ...start.input, source: { ...course.source, courseId: "other-course" } } };
  await assert.rejects(createCourseCatalogApi(async () => result({ replayed: true })).start(other));
  const legacy = { runtime: "legacy", input: { clientRequestId: cmIds.request, courseId: cmCourse().id } };
  assert.equal((await createCourseCatalogApi(async () => ({ session: cmSession(), receipt: cmReceipt("start", 1), replayed: false })).start(legacy)).session.courseId, cmCourse().id);
});
test("receipt replay preserves the child's older frozen release even if it finishes before recovery", async () => {
  const newer = { ...start, input: { ...start.input, source: { ...course.source, version: 2, releaseId: "fraction-garden-v2", contentSha256: "b".repeat(64) } } };
  assert.equal((await createCourseCatalogApi(async () => result({ replayed: true })).start(newer)).session.courseVersion, 1);
  const completed = { ...reviewedOpening(), status: "completed", stepIndex: 6, currentStep: null, completedAt: reviewedOpening().updatedAt };
  assert.equal((await createCourseCatalogApi(async () => result({ session: completed, replayed: true })).start(newer)).session.status, "completed");
  await assert.rejects(createCourseCatalogApi(async () => result()).start(newer));
});
test("aborted catalog requests do not deliver late results or invoke mutations", async () => {
  const controller = new AbortController(); controller.abort(); let called = 0;
  await assert.rejects(createCourseCatalogApi(async () => { called++; return result(); }).start(start, controller.signal), { name: "AbortError" });
  assert.equal(called, 0);
});
