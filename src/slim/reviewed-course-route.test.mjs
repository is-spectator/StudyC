import test from "node:test";
import assert from "node:assert/strict";
import { reviewedCoursePath, reviewedCourseSelection } from "./reviewed-course-route.ts";
import { parseSlimRoute } from "./routes.ts";
const set = "11111111-1111-4111-8111-111111111111", course = "22222222-2222-4222-8222-222222222222";
const base = `/platform/studyset/${set}/study-plan`;

test("course deep links are addressable inside the existing plan page and preserve their entity", () => {
  const path = reviewedCoursePath(set, course);
  assert.equal(path, `${base}?reviewedCourse=${course}`);
  assert.deepEqual(reviewedCourseSelection(path, set), { kind: "course", courseId: course });
  assert.deepEqual(parseSlimRoute(path), { kind: "plans", studySetId: set });
  assert.deepEqual(reviewedCourseSelection(`${base}?planId=${course}`, set), { kind: "list" });
});

test("ambiguous, foreign, malformed and external deep links cannot select a course", () => {
  for (const path of [
    `${base}?reviewedCourse=`, `${base}?reviewedCourse=not-an-id`,
    `${base}?reviewedCourse=${course}&reviewedCourse=${course}`,
    `${base}?reviewedCourse=${course}&slimJob=${course}`, `${base}?reviewedCourse=${course}&planId=${course}`,
    `https://evil.test/${base}?reviewedCourse=${course}`, `//evil.test/?reviewedCourse=${course}`,
    `/platform/studyset/${course}/study-plan?reviewedCourse=${course}`,
    `/platform/studyset/${set}/materials?reviewedCourse=${course}`,
    `${base}?reviewedCourse=..%2Foutside`,
  ]) assert.deepEqual(reviewedCourseSelection(path, set), { kind: "invalid" }, path);
  assert.throws(() => reviewedCoursePath(set, "../outside"), TypeError);
});

test("legacy plan bookmarks retain reviewed-course selection and expose invalid values for an honest error", () => {
  assert.deepEqual(parseSlimRoute(`/plan?space=${set}&reviewedCourse=${course}`), { kind: "redirect", path: `${base}?reviewedCourse=${course}` });
  const invalid = parseSlimRoute(`/plan?space=${set}&reviewedCourse=broken`);
  assert.deepEqual(reviewedCourseSelection(invalid.path, set), { kind: "invalid" });
});
