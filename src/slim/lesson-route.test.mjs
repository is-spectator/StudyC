import test from "node:test";
import assert from "node:assert/strict";
import { lessonPath, lessonSelection } from "./lesson-route.ts";
import { parseSlimRoute } from "./routes.ts";
import { ids } from "./lesson-test-fixtures.mjs";
const base = `/platform/studyset/${ids.set}/study-plan`;
test("classroom and parent record are distinct views inside the original plan page", () => {
  assert.deepEqual(lessonSelection(lessonPath(ids.set, ids.session), ids.set), { kind: "session", sessionId: ids.session, view: "classroom" });
  assert.deepEqual(lessonSelection(lessonPath(ids.set, ids.session, "record"), ids.set), { kind: "session", sessionId: ids.session, view: "record" });
  assert.deepEqual(parseSlimRoute(lessonPath(ids.set, ids.session)), { kind: "plans", studySetId: ids.set });
});
test("malformed, ambiguous or foreign-session links never become an active classroom", () => {
  for (const path of [`${base}?lessonSession=bad`, `${base}?lessonSession=${ids.session}&lessonSession=${ids.session}`, `${base}?lessonSession=${ids.session}&reviewedCourse=${ids.course}`, `${base}?lessonSession=${ids.session}&lessonView=teacher`, `${base}?lessonSession=${ids.session}&lessonView=record&lessonView=record`, `https://evil.test/?lessonSession=${ids.session}`, `/platform/studyset/${ids.course}/study-plan?lessonSession=${ids.session}`]) assert.deepEqual(lessonSelection(path, ids.set), { kind: "invalid" });
});
test("legacy plan links retain session and record selection", () => {
  const result = parseSlimRoute(`/plan?space=${ids.set}&lessonSession=${ids.session}&lessonView=record`);
  assert.deepEqual(lessonSelection(result.path, ids.set), { kind: "session", sessionId: ids.session, view: "record" });
});
