import test from "node:test";
import assert from "node:assert/strict";
import { AuthApiError, authApi } from "../auth/api.ts";
import { createPreparationApi, parsePreparation } from "./preparation-api.ts";
import { parseAdaptivePlan } from "./adaptive-plan.ts";
import { parseParentCourse } from "./reviewed-course-api.ts";
import { createLessonApi, parseLessonSession } from "./lesson-api.ts";
import { ids, receipt, empty, attempt } from "./lesson-test-fixtures.mjs";
import { settings, plan, prep, parentCourse, diagnosticSession, formalSession } from "./adaptive-test-fixtures.mjs";
const base = `/v1/study/sets/${ids.set}/lesson-preparations`;
test("addition parent payload preserves observed components without promoting whole-capability mastery", () => {
  const result = parseParentCourse(parentCourse(), ids.course);
  assert.equal(result.preview.steps.length, 3); assert.equal(result.preview.steps[0].questionId, "G05");
  assert.deepEqual(result.preview.adaptivePlan.preservedEvidence.map((e) => [e.component, e.claim]), [["coverage", "component_observed"], ["unique_pairs", "component_observed"]]);
  const invalid = plan(); invalid.preservedEvidence[0].claim = "mastered"; assert.throws(() => parseAdaptivePlan(invalid), { code: "invalid_response" });
  const missing = parentCourse(); delete missing.preview.adaptivePlan.preservedEvidence[0].component; assert.throws(() => parseParentCourse(missing), { code: "invalid_response" });
});
test("adaptive preview must match the exact selected sequence, learner card and preparation", () => {
  for (const mutate of [(c) => delete c.preparationId, (c) => { c.preview.steps.reverse(); }, (c) => { c.preview.adaptivePlan.learnerCardVersion = 2; }, (c) => { c.preview.recommendedQuestionIds.reverse(); }]) { const c = parentCourse(); mutate(c); assert.throws(() => parseParentCourse(c), { code: "invalid_response" }); }
});
test("only a complete built resource contains both formal course and adaptation; foreign identities fail", () => {
  const value = prep({ status: "built", courseId: ids.course, adaptation: plan() });
  assert.equal(parsePreparation(value, ids.event).adaptation.route, "addition");
  for (const change of [{ status: "prepared" }, { courseId: null }, { adaptation: null }, { learnerCardVersion: 2 }, { id: ids.course }, { settings: { ...settings(), adultAvailability: "read_only" } }]) assert.throws(() => parsePreparation({ ...value, ...change }, ids.event), { code: "invalid_response" });
});
test("diagnostic sessions allow two steps without a formal course plan, and current child content stays minimal", () => {
  assert.equal(parseLessonSession(diagnosticSession()).stepCount, 2);
  const value = formalSession(); const parsed = parseLessonSession(value); assert.equal(parsed.currentStep.presentation.expressionPreference, "written"); assert.equal(parsed.adaptation.assessmentStatus, "not_yet_assessed");
  for (const extra of [{ selectedSteps: ["G05", "I01"] }, { evidenceRefs: [] }, { reasons: ["父母理由"] }, { exposure: { I01: "unseen" } }, { startGate: { canStart: true } }]) assert.throws(() => parseLessonSession({ ...value, adaptation: { ...value.adaptation, ...extra } }), { code: "invalid_response" });
  assert.throws(() => parseLessonSession({ ...value, adaptation: plan() }), { code: "invalid_response" });
  assert.throws(() => parseLessonSession({ ...value, currentStep: { ...value.currentStep, futureSteps: [] } }), { code: "invalid_response" });
});
test("reclassified previously seen question can remain a practice with no fresh independent assessment", () => {
  const value = formalSession(); value.adaptation.assessmentStatus = "no_fresh_question"; value.currentStep.kind = "practice";
  assert.equal(parseLessonSession(value).adaptation.assessmentStatus, "no_fresh_question");
});
test("preparation create/diagnostic/build use authenticated scoped no-store transport and real addition-shaped parent payload", async () => {
  const calls = [], diagnosed = prep({ version: 2, status: "diagnosing", diagnostic: { courseId: ids.course, sessionId: ids.session } }), built = prep({ version: 3, status: "built", diagnostic: diagnosed.diagnostic, courseId: ids.course, adaptation: plan() });
  const api = createPreparationApi((path, options) => authApi(path, options, async (url, init) => {
    calls.push([url, init.method, init.body]); assert.equal(init.credentials, "same-origin"); assert.equal(init.cache, "no-store");
    return Response.json(url.endsWith("/diagnostic") ? { preparation: diagnosed, session: diagnosticSession(), receipt: receipt("start", 1), replayed: false } : url.endsWith("/build") ? { preparation: built, course: parentCourse(), replayed: false } : init.method === "POST" ? { preparation: prep({ settings: Object.fromEntries(Object.entries(settings()).reverse()) }), replayed: false } : url === base ? { items: [prep()] } : { preparation: prep() });
  }), ids.set);
  await api.list(); await api.load(ids.event); await api.create({ clientRequestId: ids.request, expectedLearnerVersion: 1, settings: settings() });
  const diagnostic = await api.diagnostic(ids.event, { clientRequestId: ids.request, expectedVersion: 1 }); assert.equal(diagnostic.session.purpose, "diagnostic");
  const result = await api.build(ids.event, { clientRequestId: ids.request, expectedVersion: 2 }); assert.equal(result.course.preview.adaptivePlan.preservedEvidence[1].component, "unique_pairs");
  assert.deepEqual(calls.map((c) => c[0]), [base, `${base}/${ids.event}`, base, `${base}/${ids.event}/diagnostic`, `${base}/${ids.event}/build`]);
});
test("clarification is a separate immutable command; the first original draft is not rewritten", async () => {
  const first = attempt({ response: { ...empty(), pairs: [{ from: "A", to: "B" }, { from: "B", to: "C" }] } }), calls = [];
  const value = diagnosticSession({ version: 3, attempts: [first], conceptClarification: { prompt: "AC也算一条吗？", answer: "no" }, capabilities: { ...diagnosticSession().capabilities, canClarifyConcept: false } });
  const api = createLessonApi(async (path, options) => { calls.push(structuredClone(options.body)); return { session: value, receipt: receipt("clarify_concept", 3), replayed: calls.length > 1 }; }, ids.set);
  const input = { clientRequestId: ids.request, expectedVersion: 2, stepId: "D01", action: "clarify_concept", answer: "no", adultHelp: "none" };
  const result = await api.action(ids.session, input); await api.action(ids.session, input);
  assert.deepEqual(calls[0], calls[1]); assert.equal(calls[0].answer, "no"); assert.deepEqual(result.session.attempts[0].response, first.response);
});
test("child handoff choices and explicit adult resume are sent exactly, not converted to long-term learner edits", async () => {
  const calls = [], api = createLessonApi(async (path, options) => { calls.push({ path, body: options.body }); return { session: formalSession(), receipt: receipt(path.endsWith("/sessions") ? "start" : "resume", 1), replayed: false }; }, ids.set);
  await api.start(ids.course, { clientRequestId: ids.request, expectedCourseVersion: 1, childChoice: { presentationPreference: "show_first", expressionPreference: "written" }, adultAvailability: "present" });
  await api.action(ids.session, { clientRequestId: ids.request, expectedVersion: 1, stepId: "G05", action: "resume", adultAvailability: "none" });
  assert.equal(calls[0].body.childChoice.presentationPreference, "show_first"); assert.equal(calls[1].body.adultAvailability, "none"); assert.equal(calls.some((c) => c.path.includes("/learner")), false);
});
test("unknown/conflicted preparation results never auto-retry or silently swap the original key", async () => {
  const calls = [], api = createPreparationApi(async (path, options) => { calls.push([path, options.body]); throw new AuthApiError("version_conflict", "核对", 409); }, ids.set);
  const input = { clientRequestId: ids.request, expectedVersion: 2 }; await assert.rejects(api.build(ids.event, input), { status: 409 }); assert.equal(calls.length, 1); await assert.rejects(api.build(ids.event, input)); assert.deepEqual(calls[0], calls[1]);
});
test("invalid requests and cancelled response scopes fail before being adopted", async () => {
  const never = createPreparationApi(async () => assert.fail("transport"), ids.set);
  await assert.rejects(never.create({ clientRequestId: ids.request, expectedLearnerVersion: 1, settings: { ...settings(), sessionMinutes: 0 } }), { code: "invalid_request" });
  await assert.rejects(never.build(ids.event, { clientRequestId: ids.request, expectedVersion: 0 }), { code: "invalid_request" });
  const c = new AbortController(), late = createPreparationApi(async () => { c.abort(); return { preparation: prep() }; }, ids.set); await assert.rejects(late.load(ids.event, c.signal), { name: "AbortError" });
});
