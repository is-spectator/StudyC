import test from "node:test";
import assert from "node:assert/strict";
import { preparationPath, preparationSelection } from "./preparation-route.ts";
import { lessonSelection, lessonSetupPath } from "./lesson-route.ts";
import { reviewedCourseSelection } from "./reviewed-course-route.ts";
import { parseSlimRoute } from "./routes.ts";
import { ids } from "./lesson-test-fixtures.mjs";
const base = `/platform/studyset/${ids.set}/study-plan`;
test("continuous preparation and child handoff stay inside the existing plan page", () => {
  assert.deepEqual(preparationSelection(preparationPath(ids.set, "new"), ids.set), { kind: "new" });
  assert.deepEqual(preparationSelection(preparationPath(ids.set, ids.event), ids.set), { kind: "preparation", preparationId: ids.event });
  assert.deepEqual(lessonSelection(lessonSetupPath(ids.set, ids.course), ids.set), { kind: "setup", courseId: ids.course });
  assert.deepEqual(parseSlimRoute(lessonSetupPath(ids.set, ids.course)), { kind: "plans", studySetId: ids.set });
});
test("foreign, duplicate and mixed preparation/setup paths cannot show an ambiguous child or parent view", () => {
  for (const query of ["preparation=bad", `preparation=${ids.event}&preparation=${ids.event}`, `preparation=${ids.event}&lessonSession=${ids.session}`, `preparation=${ids.event}&lessonSetup=${ids.course}`, `preparation=${ids.event}&reviewedCourse=${ids.course}`, `preparation=new&planId=${ids.course}`]) assert.equal(preparationSelection(`${base}?${query}`, ids.set).kind, "invalid");
  assert.equal(preparationSelection(preparationPath(ids.course, ids.event), ids.set).kind, "invalid");
  for (const query of ["lessonSetup=bad", `lessonSetup=${ids.course}&lessonSetup=${ids.course}`, `lessonSetup=${ids.course}&lessonSession=${ids.session}`, `lessonSetup=${ids.course}&lessonView=record`, `lessonSetup=${ids.course}&preparation=new`, `lessonSetup=${ids.course}&reviewedCourse=${ids.course}`]) assert.equal(lessonSelection(`${base}?${query}`, ids.set).kind, "invalid");
  assert.equal(reviewedCourseSelection(`${base}?reviewedCourse=${ids.course}&lessonSetup=${ids.course}`, ids.set).kind, "invalid");
});
