import test from "node:test";
import assert from "node:assert/strict";
import { parseReviewedMarketCourse } from "./reviewed-market-contract.ts";
import { parseMarketCourse, validClassroomStart } from "./course-market-api.ts";
import { cmCourse, cmIds } from "./course-market-fixtures.mjs";
import { catalogReviewedCourse } from "./course-catalog-fixtures.mjs";
const fixture = catalogReviewedCourse();

test("reviewed metadata accepts the sixth-grade course and versioned releases without legacy coercion", () => {
  assert.deepEqual(parseReviewedMarketCourse(fixture), fixture);
  assert.equal(parseReviewedMarketCourse({ ...fixture, version: 2, releaseId: "fraction-garden-v2", source: { ...fixture.source, version: 2, releaseId: "fraction-garden-v2" } }).version, 2);
  const parsed = parseReviewedMarketCourse(fixture); parsed.topics.push("local");
  assert.notDeepEqual(parsed.topics, fixture.topics);
});
test("a second reviewed course carries its own cover and pinned source", () => {
  const bottles = { ...fixture, id: "fraction-bottles", releaseId: "fraction-bottles-v1", title: "一共能装几瓶？", coverKind: "fraction_bottles",
    source: { ...fixture.source, courseId: "fraction-bottles", releaseId: "fraction-bottles-v1" } };
  assert.deepEqual(parseReviewedMarketCourse(bottles), bottles);
  assert.throws(() => parseReviewedMarketCourse({ ...bottles, source: fixture.source }));
  assert.throws(() => parseReviewedMarketCourse({ ...bottles, coverKind: "unknown" }));
});
test("the legacy four courses remain parseable; reviewed releases cannot be forced into their player", () => {
  assert.deepEqual(parseMarketCourse(cmCourse()), cmCourse());
  assert.equal(validClassroomStart({ clientRequestId: cmIds.request, courseId: fixture.id }), false);
  assert.throws(() => parseMarketCourse(fixture));
});
test("rejects private payloads, mismatched published sources and ambiguous availability", () => {
  for (const patch of [{ tasks: [] }, { html: "<script>unsafe</script>" }, { learnerId: "private" }, { availability: "integration_pending" }, { availability: "unavailable", unavailableReason: null }, { unavailableReason: "cannot start" }, { source: { ...fixture.source, courseId: "another" } }, { version: 0 }, { version: 1.5 }, { level: "小学起步" }, { contentSha256: "bad" }, { adaptationPaths: ["generated"] }, { id: "../other" }])
    assert.throws(() => parseReviewedMarketCourse({ ...fixture, ...patch }), /invalid_reviewed_market_course/);
  const missing = { ...fixture }; delete missing.releaseId;
  assert.throws(() => parseReviewedMarketCourse(missing));
  assert.equal(parseReviewedMarketCourse({ ...fixture, availability: "unavailable", unavailableReason: "课堂服务暂未开启，请稍后再试。" }).availability, "unavailable");
});
