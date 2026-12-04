import test from "node:test";
import assert from "node:assert/strict";
import { parseSlimRoute, isSlimPage } from "./routes.ts";
const set = "a9a67b45-31d9-41e7-b552-c14798e842ae",
  id = "c54bf4bc-09be-4654-a491-240f775a32c2";
const root = "/platform/studyset/" + set;
test("Slim exposes only StudyC material, dashboard, plan and chat routes", () => {
  for (const path of [
    "/platform/studysets",
    root,
    root + "/materials",
    root + "/material/" + id,
    root + "/material/new",
    root + "/study-plan?planId=" + id,
    root + "/chat/new",
    root + "/chat/" + id,
  ])
    assert.equal(isSlimPage(path), true, path);
  for (const path of [
    "/platform/apps",
    "/platform/qbank",
    "/platform/settings",
    "/platform/profile",
    "/platform/calendar",
    "/platform/folders",
    "/platform/search",
    "/platform/trash",
    "/platform/import",
    "/platform/review-center",
    root + "/flashcards",
    root + "/flashcards/" + id + "/view",
    root + "/practice",
    root + "/notes",
    root + "/read",
    root + "/audio-recap-v2",
    root + "/tutor-me",
    root + "/live-lecture",
    root + "/explainers",
    root + "/plugins",
  ])
    assert.equal(parseSlimRoute(path).kind, "not-found", path);
});
test("existing Slim bookmarks resolve to the shared StudyC pages without losing generation IDs or threads", () => {
  assert.deepEqual(parseSlimRoute("/?space=" + set), {
    kind: "redirect",
    path: root,
  });
  assert.deepEqual(parseSlimRoute("/materials?space=" + set + "&upload=1"), {
    kind: "redirect",
    path: root + "/materials?upload=1",
  });
  assert.deepEqual(parseSlimRoute("/plan?space=" + set + "&plan=" + id), {
    kind: "redirect",
    path: root + "/study-plan?slimJob=" + id,
  });
  assert.deepEqual(parseSlimRoute("/chat?space=" + set + "&thread=" + id), {
    kind: "redirect",
    path: root + "/chat/" + id,
  });
  for (const path of [
    "https://evil.test/materials?space=" + set,
    "//evil.test/materials?space=" + set,
    "/platform/\\x",
    "/materials?space=not-an-id",
  ])
    assert.equal(parseSlimRoute(path).kind, "not-found", path);
});

test("market, owned courses and classrooms have bounded independent routes", () => {
  assert.deepEqual(parseSlimRoute('/platform/market'), {kind:'market'});
  assert.deepEqual(parseSlimRoute('/platform/market/compare-quantities-v1'), {kind:'market',courseId:'compare-quantities-v1'});
  assert.deepEqual(parseSlimRoute('/platform/courses'), {kind:'classrooms'});
  assert.deepEqual(parseSlimRoute('/platform/classroom/'+id.toUpperCase()), {kind:'classroom',sessionId:id});
  for (const path of ['/platform/market/bad/extra','/platform/market/%3Cscript%3E','/platform/classroom/not-an-id','/platform/classroom/'+id+'/answers','//elsewhere.test/platform/market']) {
    assert.equal(parseSlimRoute(path).kind,'not-found',path);
  }
});

test("the learner card is a standalone Slim page, not a study set or profile editor route", () => {
  for (const path of ['/platform/learner', '/platform/learner/', '/platform/learner?from=account']) {
    assert.deepEqual(parseSlimRoute(path), {kind: 'learner'});
    assert.equal(isSlimPage(path), true);
  }
  for (const path of ['/platform/learner/another-child', '/platform/learners', '//elsewhere.test/platform/learner']) {
    assert.equal(parseSlimRoute(path).kind, 'not-found', path);
  }
});
