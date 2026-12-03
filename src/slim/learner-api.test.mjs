import test from "node:test";
import assert from "node:assert/strict";
import { createLearnerApi, parseLearnerResponse, validLearnerFields } from "./learner-api.ts";
import { authApi, AuthApiError, sessionHeaders } from "../auth/api.ts";

const fields = {
  nickname: "", ageMonths: null, language: null, readingSupport: null,
  responseMode: null, sessionMinutes: null, learningGoal: "",
  parentDescription: "", presentationPreference: null,
};
const skills = ["线段与端点", "有序枚举", "避免重复", "加法汇总", "新图迁移"].map((label, index) => ({
  id: `C${index + 1}`, label, unit: "segment_counting.v1", status: "unobserved", evidenceCount: 0,
}));
function response(changes = {}) {
  return { learner: { id: null, version: 0, fields: { ...fields }, source: null, confirmed: false, updatedAt: null, skills: structuredClone(skills), hypotheses: [], ...changes } };
}
const created = () => response({ id: "learner-one", version: 1, source: "parent", confirmed: true, updatedAt: "2026-12-03T01:00:00.000Z" });

test("unknown learner fields remain null and the five skills remain unobserved", () => {
  const learner = parseLearnerResponse(response());
  assert.equal(learner.id, null);
  assert.deepEqual(learner.fields, fields);
  assert.deepEqual(learner.skills.map((skill) => [skill.id, skill.status, skill.evidenceCount]), skills.map((skill) => [skill.id, "unobserved", 0]));
  assert.deepEqual(learner.hypotheses, []);
});

test("response validation rejects missing fields, duplicate skills, fabricated attainment and inconsistent versions", () => {
  const { parentDescription, ...incomplete } = fields;
  for (const value of [
    {}, { learner: null }, response({ fields: incomplete }), response({ fields: { ...fields, totalScore: 100 } }),
    response({ fields: { ...fields, ageMonths: "80" } }), response({ fields: { ...fields, readingSupport: "visual_learner" } }),
    response({ skills: [...skills.slice(0, 4), skills[0]] }),
    response({ skills: skills.map((skill) => ({ ...skill, status: "mastered", evidenceCount: 1 })) }),
    response({ hypotheses: ["孩子不适合数学"] }), response({ version: 1 }),
    createdWith({ confirmed: false }), createdWith({ updatedAt: "not-a-date" }),
  ]) assert.throws(() => parseLearnerResponse(value), { code: "invalid_response" });
});

function createdWith(changes) { return { learner: { ...created().learner, ...changes } }; }

test("full fields validate bounds and nullable choices without accepting extra keys", () => {
  assert.equal(validLearnerFields(fields), true);
  assert.equal(validLearnerFields({ ...fields, ageMonths: 0, sessionMinutes: 5 }), true);
  assert.equal(validLearnerFields({ ...fields, ageMonths: 1200, sessionMinutes: 60, nickname: "小".repeat(40), parentDescription: "话".repeat(1000) }), true);
  for (const patch of [
    { ageMonths: -1 }, { ageMonths: 80.5 }, { ageMonths: 1201 },
    { sessionMinutes: 0 }, { sessionMinutes: 4 }, { sessionMinutes: 61 }, { sessionMinutes: 5.5 },
    { nickname: "名".repeat(41) }, { learningGoal: "愿".repeat(1001) },
    { parentDescription: "话".repeat(1001) }, { language: "fr" }, { responseMode: "typing" },
    { presentationPreference: "fixed_personality" }, { score: 0 },
  ]) assert.equal(validLearnerFields({ ...fields, ...patch }), false, JSON.stringify(patch));
});

test("load and all-unknown creation use only the authenticated no-store learner endpoint", async () => {
  const calls = [];
  const session = { userId: "11111111-1111-4111-8111-111111111111", csrfToken: "a".repeat(43) };
  const api = createLearnerApi((path, options) => authApi(path, { ...options, headers: sessionHeaders(session) }, async (path, init) => {
    calls.push({ path, method: init.method, body: init.body });
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.get("X-CSRF-Token"), session.csrfToken);
    assert.equal(init.headers.get("X-PlanPlan-Expected-User"), session.userId);
    return Response.json(init.method === "PATCH" ? created() : response());
  }));
  assert.equal((await api.load()).id, null);
  assert.equal((await api.save(0, fields)).id, "learner-one");
  assert.deepEqual(calls, [
    { path: "/v1/study/learner", method: "GET", body: undefined },
    { path: "/v1/study/learner", method: "PATCH", body: JSON.stringify({ expectedVersion: 0, fields }) },
  ]);
});

test("invalid updates never reach the transport and mutations carry an independent full-field snapshot", async () => {
  let calls = 0;
  const api = createLearnerApi(async (_path, options) => {
    calls += 1;
    assert.deepEqual(Object.keys(options.body).sort(), ["expectedVersion", "fields"]);
    assert.deepEqual(options.body.fields, fields);
    return created();
  });
  for (const version of [-1, 0.5, NaN]) await assert.rejects(api.save(version, fields), { code: "invalid_request" });
  await assert.rejects(api.save(0, { ...fields, unexpected: true }), { code: "invalid_request" });
  assert.equal(calls, 0);
  await api.save(0, fields);
  assert.equal(calls, 1);
});

test("409 conflicts propagate without an automatic reload, merge or retry", async () => {
  const calls = [];
  const api = createLearnerApi(async (path, options) => {
    calls.push([path, options.method]);
    throw new AuthApiError("version_conflict", "版本已变更", 409);
  });
  await assert.rejects(api.save(3, fields), { code: "version_conflict", status: 409 });
  assert.deepEqual(calls, [["/v1/study/learner", "PATCH"]]);
});

test("cancelled reads and saves cannot commit a late response to the UI", async () => {
  const already = new AbortController();
  already.abort();
  const unused = createLearnerApi(async () => assert.fail("aborted call reached transport"));
  await assert.rejects(unused.load(already.signal), { name: "AbortError" });
  await assert.rejects(unused.save(0, fields, already.signal), { name: "AbortError" });
  for (const operation of ["load", "save"]) {
    const controller = new AbortController();
    const api = createLearnerApi(async () => { controller.abort(); return created(); });
    await assert.rejects(operation === "load" ? api.load(controller.signal) : api.save(0, fields, controller.signal), { name: "AbortError" });
  }
});

test("a save must return the next stored version, never an empty card or an older success", async () => {
  for (const result of [response(), createdWith({ version: 3 })]) {
    const api = createLearnerApi(async () => result);
    await assert.rejects(api.save(0, fields), { code: "invalid_response" });
  }
});

test("multiline original wording keeps LF and tabs, normalizes CRLF and rejects invalid text", async () => {
  const entered = { ...fields, nickname: " 小禾 ", learningGoal: "先试\r\n再解释\t原因", parentDescription: "他说：我想先试。\r\n今天\t需要读题。😊" };
  const normalized = { ...entered, nickname: "小禾", learningGoal: "先试\n再解释\t原因", parentDescription: "他说：我想先试。\n今天\t需要读题。😊" };
  const api = createLearnerApi(async (_path, options) => {
    assert.deepEqual(options.body.fields, normalized);
    return createdWith({ fields: normalized });
  });
  assert.deepEqual((await api.save(0, entered)).fields, normalized);
  for (const key of ["learningGoal", "parentDescription"]) {
    for (const invalid of ["前\0后", "前\r后", "前\u000b后", "前\u007f后", "前\u0085后", "前\ud800后", "前\udfff后"]) {
      assert.equal(validLearnerFields({ ...fields, [key]: invalid }), false, `${key}: ${JSON.stringify(invalid)}`);
    }
  }
  for (const invalid of ["前\n后", "前\t后", "前\r\n后", "前\ud800后"]) {
    assert.equal(validLearnerFields({ ...fields, nickname: invalid }), false);
  }
});
