import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseReviewedMarketCourse } from "./reviewed-market-contract.ts";
import { parseMarketCourse, validClassroomStart } from "./course-market-api.ts";
import { cmCourse, cmIds } from "./course-market-fixtures.mjs";
const fixture = JSON.parse(readFileSync(new URL("./fixtures/reviewed-fraction-market.json", import.meta.url), "utf8"));

test("reviewed metadata accepts the sixth-grade course and versioned releases without legacy coercion", () => {
  assert.deepEqual(parseReviewedMarketCourse(fixture), fixture);
  assert.equal(parseReviewedMarketCourse({ ...fixture, version: 2, releaseId: "fraction-garden-v2" }).version, 2);
  const parsed = parseReviewedMarketCourse(fixture); parsed.topics.push("local");
  assert.notDeepEqual(parsed.topics, fixture.topics);
});
test("the legacy four courses remain parseable; pending releases cannot start in their unsupported player", () => {
  assert.deepEqual(parseMarketCourse(cmCourse()), cmCourse());
  assert.equal(validClassroomStart({ clientRequestId: cmIds.request, courseId: fixture.id }), false);
  assert.throws(() => parseMarketCourse(fixture));
});
test("rejects answer rules, raw HTML, personal fields and self-declared apply readiness", () => {
  for (const patch of [{ tasks: [] }, { html: "<script>unsafe</script>" }, { learnerId: "private" }, { availability: "ready" }, { version: 0 }, { version: 1.5 }, { level: "小学起步" }, { contentSha256: "bad" }, { adaptationPaths: ["generated"] }, { id: "../other" }])
    assert.throws(() => parseReviewedMarketCourse({ ...fixture, ...patch }), /invalid_reviewed_market_course/);
  const missing = { ...fixture }; delete missing.releaseId;
  assert.throws(() => parseReviewedMarketCourse(missing));
});
