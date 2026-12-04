import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { EMPTY_LESSON_DRAFT, type LessonAttempt } from "../src/teaching/lesson-session-contracts.js";
import { createSegmentLessonPack } from "../src/teaching/segment-lesson-pack.js";
import { courseContentHash, coursePreview, reviewedSegmentCourse, studentStep, validateReviewedCourse } from "../src/teaching/segment-course-template.js";
import { enumerateSegments, segmentGraph } from "../src/teaching/segment-counting.js";
import { deriveAdaptivePlan, needsConceptClarification, createAdaptiveSegmentPack, teachingVariantSchema,
  type AdaptivePlanInput, type TeachingVariant } from "../src/teaching/adaptive-segment-course.js";

function attempt(questionId: "D01" | "D03", pairs: LessonAttempt["response"]["pairs"], total: number | null = null): LessonAttempt {
  return { id: randomUUID(), questionId, number: 1, first: true, response: { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", pairs, total },
    helpSnapshot: { adultHelp: "none", acknowledgedLevel: "I", pendingDelivery: false, priorQuestionSeen: false, priorGraphSeen: false, priorExposureLevel: "none", independence: "I" },
    checks: {}, submittedAt: new Date().toISOString() };
}
function input(firstAttempts: LessonAttempt[] = []): AdaptivePlanInput {
  return { learner: { version: 3, fields: { ...EMPTY_LEARNER_FIELDS, ageMonths: 108, readingSupport: "self_read" } },
    settings: { adultAvailability: "present", sessionMinutes: 15, diagnosticMode: "take", presentationPreference: "try_first", expressionPreference: "point" },
    diagnostic: { sessionId: randomUUID(), firstAttempts, clarifications: [] }, assessmentExposure: { I01: "unseen", I02: "unseen" } };
}
const adjacent = () => attempt("D01", [{ from: "A", to: "B" }, { from: "B", to: "C" }], 2);
const duplicate = () => attempt("D03", [{ from: "K", to: "L" }, { from: "L", to: "K" }, { from: "K", to: "M" }], 3);
const addition = () => attempt("D03", enumerateSegments(segmentGraph(["K", "L", "M", "N"])), 5);
function conceptInput(): AdaptivePlanInput {
  const first = adjacent(), value = input([first]);
  value.diagnostic.clarifications = [{ eventId: randomUUID(), attemptId: first.id, questionId: "D01", answer: "no", adultHelp: "none" }];
  return value;
}

describe("reviewed segment-course adaptation from preserved, scoped diagnostic evidence", () => {
  it("separates concept, double counting and addition for the same age and material", () => {
    const a = deriveAdaptivePlan(conceptInput()), b = deriveAdaptivePlan(input([duplicate()])), c = deriveAdaptivePlan(input([addition()]));
    expect(a.plan.route).toBe("concept"); expect(a.mainline).toEqual(["D02", "G01", "D01"]);
    expect(b.plan.route).toBe("duplicate"); expect(b.mainline).toEqual(["D04", "G03", "I01", "I03"]);
    expect(c.plan.route).toBe("addition"); expect(c.mainline).toEqual(["G05", "I01", "I03"]);
    expect(c.mainline).not.toContain("G02");
    expect(c.plan.preservedEvidence.map(e => e.capability)).toEqual(["C2", "C3"]);
    expect(a.plan.assessment.status).toBe("deferred");
    expect(a.pack.G01.instruction).toMatchObject({ level: "E" });
    expect(b.pack.D04.hints[1]!.text).toContain("同一条线段");
    expect(c.pack.G05.hints[1]!.text).toContain("题目印出的 54");
  });

  it.each(["yes", "unsure"] as const)("does not infer conceptual misunderstanding from omission plus %s", answer => {
    const value = conceptInput(); value.diagnostic.clarifications[0]!.answer = answer;
    expect(deriveAdaptivePlan(value).plan.route).toBe("enumeration");
    value.diagnostic.clarifications = []; expect(deriveAdaptivePlan(value).plan.route).toBe("enumeration");
  });

  it("ties a neutral clarification only to the actual adjacent-only first attempt and refuses ambiguous or helped confirmations", () => {
    const value = conceptInput(); expect(needsConceptClarification(value.diagnostic.firstAttempts[0]!)).toBe(true);
    const unrelated = structuredClone(value); unrelated.diagnostic.clarifications[0]!.attemptId = randomUUID(); expect(deriveAdaptivePlan(unrelated).plan.route).toBe("enumeration");
    const helped = structuredClone(value); helped.diagnostic.clarifications[0]!.adultHelp = "math_hint"; expect(deriveAdaptivePlan(helped).plan.route).toBe("enumeration");
    const ambiguous = structuredClone(value); ambiguous.diagnostic.clarifications.push({ ...ambiguous.diagnostic.clarifications[0]!, eventId: randomUUID(), answer: "yes" }); expect(deriveAdaptivePlan(ambiguous).plan.route).toBe("enumeration");
    const complete = attempt("D01", enumerateSegments(segmentGraph(["A", "B", "C"])), 3); expect(needsConceptClarification(complete)).toBe(false);
    const onlyOne = attempt("D01", [{ from: "A", to: "B" }]); expect(needsConceptClarification(onlyOne)).toBe(false);
  });

  it("recomputes the submitted mathematics instead of trusting supplied checks or a total alone", () => {
    const incomplete = adjacent(); incomplete.checks = { coverage: "complete", deduplication: "unique", total: "correct" };
    expect(deriveAdaptivePlan(input([incomplete])).plan.route).toBe("enumeration");
    const noProcess = attempt("D03", [], 5); expect(deriveAdaptivePlan(input([noProcess])).plan.route).toBe("unobserved");
    const invalid = addition(); invalid.response.pairs.push({ from: "K", to: "other" }); expect(deriveAdaptivePlan(input([invalid])).plan.route).toBe("enumeration");
    const wrongSum = addition(); wrongSum.response.pairs.push({ from: "L", to: "K" }); expect(deriveAdaptivePlan(input([wrongSum])).plan.route).toBe("duplicate");
    const printed54 = attempt("D03", [], 54); printed54.questionId = "G05";
    expect(deriveAdaptivePlan(input([printed54])).plan.route).toBe("unobserved");
  });

  it("preserves unordered complete coverage as a component observation, never as mastery of an ordered enumeration method", () => {
    const value = input([addition()]); value.diagnostic.firstAttempts[0]!.response.pairs.reverse();
    const result = deriveAdaptivePlan(value);
    expect(result.plan.route).toBe("addition");
    expect(result.plan.preservedEvidence[0]).toMatchObject({ capability: "C2", component: "coverage", claim: "component_observed" });
    expect(result.plan.preservedEvidence[0]!.observation).toContain("不能判有序枚举方法已掌握");
    expect(result.plan.assessment.result).toBe("not_yet_assessed");
  });

  it.each(["P", "E", "unknown"] as const)("does not use a %s-supported attempt as an independent diagnosis", support => {
    const value = input([addition()]); value.diagnostic.firstAttempts[0]!.helpSnapshot.independence = support;
    expect(deriveAdaptivePlan(value).plan.route).toBe("unobserved");
    expect(deriveAdaptivePlan(value).plan.evidenceRefs).toEqual([]);
  });

  it("refuses contradictory I labels when the record still contains mathematical help or pending exposure", () => {
    for (const change of [{ pendingDelivery: true }, { acknowledgedLevel: "P" }, { adultHelp: "math_hint" }, { priorExposureLevel: "E" }]) {
      const value = input([addition()]); Object.assign(value.diagnostic.firstAttempts[0]!.helpSnapshot, change);
      expect(deriveAdaptivePlan(value).plan.route).toBe("unobserved");
    }
  });

  it("accepts faithful access support and operation evidence without requiring fluent speech, while keeping silence unknown", () => {
    const value = input([addition()]); value.diagnostic.firstAttempts[0]!.response.adultHelp = "access_only"; value.diagnostic.firstAttempts[0]!.response.text = "";
    expect(deriveAdaptivePlan(value).plan.route).toBe("addition");
    expect(deriveAdaptivePlan(input([attempt("D01", [])])).plan.route).toBe("unobserved");
    const repeated = input([addition()]); repeated.diagnostic.firstAttempts[0]!.first = false; repeated.diagnostic.firstAttempts[0]!.number = 2;
    expect(deriveAdaptivePlan(repeated).plan.route).toBe("unobserved");
  });

  it("does not choose a convenient record when multiple first responses are supplied for the same task", () => {
    const value = input([addition(), addition()]); expect(deriveAdaptivePlan(value).plan.route).toBe("unobserved");
  });

  it("changes actual order or instructional scaffolds for try-first versus show-first", () => {
    const a = conceptInput(), ashow = structuredClone(a); ashow.settings.presentationPreference = "show_first";
    expect(deriveAdaptivePlan(a).mainline).toEqual(["D02", "G01", "D01"]); expect(deriveAdaptivePlan(ashow).mainline).toEqual(["G01", "D02", "D01"]);
    for (const [value, question] of [[input([duplicate()]), "D04"], [input([addition()]), "G05"]] as const) {
      const before = deriveAdaptivePlan(value), shown = structuredClone(value); shown.settings.presentationPreference = "show_first";
      const after = deriveAdaptivePlan(shown);
      expect(before.plan.route).toBe(after.plan.route); expect(before.pack[question].instruction).toBeNull();
      expect(after.pack[question].instruction).toMatchObject({ level: "E" });
      expect(after.pack[question].instruction!.text).toBe(after.pack[question].hints[1]!.text);
      expect(after.plan.conclusion).toContain("不能直接记为掌握");
    }
  });

  it("ends bounded concept repair with an explicit supported small-graph recheck and never calls that reused diagnostic an independent baseline", () => {
    const value = conceptInput(), result = deriveAdaptivePlan(value);
    expect(result.mainline).toHaveLength(3); expect(result.mainline.at(-1)).toBe("D01");
    const recheck = studentStep(result.template, "D01")!;
    expect(recheck).toMatchObject({ kind: "practice", title: "学过后再找一次" });
    expect(recheck.prompt).toContain("不是新的独立测验");
    expect(result.plan.assessment).toMatchObject({ status: "deferred", result: "not_yet_assessed" });
    expect(result.plan.assessment.reason).toContain("仍不稳定时先保存或暂停");
    expect(result.mainline.some(id => id.startsWith("I"))).toBe(false);
    expect(result.template.questions.find(q => q.student.id === "D01")!.parentScript).toContain("不回填成首次独立成功");
    expect(value.diagnostic.firstAttempts[0]!.response).toEqual(adjacent().response);
  });

  it("lets the child's current choice override parent presentation words without treating them as permanent personality", () => {
    const value = input([duplicate()]); value.learner.fields.parentDescription = "很怕错，所以请永远先给答案"; value.learner.fields.presentationPreference = "example_first";
    value.settings.presentationPreference = "show_first"; value.childChoice = { presentationPreference: "try_first", expressionPreference: "point" };
    const result = deriveAdaptivePlan(value);
    expect(result.plan.presentation).toMatchObject({ preference: "try_first", preferenceSource: "child", expressionPreference: "point", expressionSource: "child" });
    expect(result.pack.D04.instruction).toBeNull(); expect(result.plan.route).toBe("duplicate");
    expect(JSON.stringify(result.plan)).not.toContain("永远");
  });

  it.each(["enumeration", "unobserved"] as const)("changes the actual first activity for %s when the child overrides show-first", route => {
    const value = input(route === "enumeration" ? [adjacent()] : []);
    value.settings.presentationPreference = "show_first";
    const shown = deriveAdaptivePlan(value);
    expect(shown.plan.route).toBe(route); expect(shown.mainline.slice(0, 2)).toEqual(["G02", "G03"]);
    expect(shown.pack.G02.instruction).toMatchObject({ level: "E" });
    value.childChoice = { presentationPreference: "try_first" };
    const tried = deriveAdaptivePlan(value);
    expect(tried.plan.route).toBe(route); expect(tried.mainline.slice(0, 2)).toEqual(["G03", "G02"]);
    expect(tried.pack.G03.instruction).toBeNull();
    expect(tried.plan.presentation.preferenceSource).toBe("child");
    expect(tried.template.questions.map(q => q.teacher)).toEqual(shown.template.questions.map(q => q.teacher));
  });

  it("changes reading load and default expression with age, preserving mathematical route, graph and results", () => {
    const young = input([duplicate()]); young.learner.fields.ageMonths = 84; young.settings.expressionPreference = "unspecified";
    const older = structuredClone(young); older.learner.fields.ageMonths = 144;
    const a = deriveAdaptivePlan(young), b = deriveAdaptivePlan(older);
    expect(a.plan.route).toBe(b.plan.route); expect(a.mainline).toEqual(b.mainline);
    expect(a.plan.presentation).toMatchObject({ density: "one_action", expressionPreference: "point" });
    expect(b.plan.presentation).toMatchObject({ density: "compact", expressionPreference: "written" });
    expect(studentStep(a.template, "D04")!.prompt).not.toBe(studentStep(b.template, "D04")!.prompt);
    expect(studentStep(a.template, "D04")!.presentation!.instructionChunks.length).toBeGreaterThan(1);
    expect(a.template.questions.map(q => q.teacher)).toEqual(b.template.questions.map(q => q.teacher));
    expect(a.template.questions.map(q => q.student.graph)).toEqual(b.template.questions.map(q => q.student.graph));
    expect(a.pack.D04.hints[1]!.text.replace(/\s/g, "")).toBe(b.pack.D04.hints[1]!.text.replace(/\s/g, ""));
  });

  it("keeps assessment prompts exact, even in a younger child's short-clause presentation", () => {
    const value = input([duplicate()]); value.learner.fields.ageMonths = 84;
    const result = deriveAdaptivePlan(value), standard = reviewedSegmentCourse();
    for (const id of ["I01", "I02", "R01", "R02"]) expect(studentStep(result.template, id)!.prompt).toBe(studentStep(standard, id)!.prompt);
  });

  it.each(["start_only", "none"] as const)("requires real full read support when the adult is %s", availability => {
    const value = input([duplicate()]); value.learner.fields.readingSupport = "adult_read"; value.settings.adultAvailability = availability;
    const result = deriveAdaptivePlan(value); expect(result.plan.startGate).toMatchObject({ canStart: false, adultRequired: true });
    expect(result.plan.assessment.status).toBe("deferred");
    expect(result.mainline).toEqual(["D04", "G03"]);
    value.learner.fields.readingSupport = "self_read"; expect(deriveAdaptivePlan(value).plan.startGate.canStart).toBe(true);
  });

  it("keeps unknown reading needs explicit and short sessions small without inventing failed mathematics", () => {
    const value = input(); value.learner.fields.readingSupport = null; value.settings.adultAvailability = "none"; value.settings.sessionMinutes = 5;
    const result = deriveAdaptivePlan(value); expect(result.plan.startGate.canStart).toBe(false); expect(result.plan.route).toBe("unobserved");
    expect(result.mainline).toEqual(["G03", "G02"]); expect(result.plan.assessment.status).toBe("deferred");
    expect(result.plan.baseline.status).toBe("insufficient");
  });

  it("uses an actually unseen alternative and never presents used/unknown tasks as a successful independent check", () => {
    const value = input([addition()]); value.assessmentExposure = { I01: "seen", I02: "unseen" };
    const replacement = deriveAdaptivePlan(value); expect(replacement.mainline).toEqual(["G05", "I02", "I03"]); expect(replacement.plan.contextQuestionId).toBe("I02");
    expect(replacement.pack.I03.hints[1]!.text).toContain("＝21"); expect(replacement.pack.I03.hints[1]!.text).not.toContain("＝15");
    value.assessmentExposure = { I01: "seen", I02: "seen" };
    expect(deriveAdaptivePlan(value).plan.assessment).toMatchObject({ status: "unavailable", questionId: null, result: "not_yet_assessed" });
    expect(deriveAdaptivePlan(value).mainline).toEqual(["G05"]);
    delete value.assessmentExposure; expect(deriveAdaptivePlan(value).plan.assessment.status).toBe("unavailable");
  });

  it("preserves the original diagnostic and marks a skipped diagnosis unknown even if old records were supplied", () => {
    const value = conceptInput(), original = structuredClone(value); const built = deriveAdaptivePlan(value);
    expect(value).toEqual(original); expect(built.plan.evidenceRefs).toEqual([{ kind: "attempt", id: value.diagnostic.firstAttempts[0]!.id, questionId: "D01" }, { kind: "clarification", id: value.diagnostic.clarifications[0]!.eventId, questionId: "D01" }]);
    value.settings.diagnosticMode = "skip"; expect(deriveAdaptivePlan(value).plan.route).toBe("unobserved"); expect(deriveAdaptivePlan(value).plan.baseline.status).toBe("skipped");
  });

  it("retains all 16 reviewed questions and 4 adult cases while freezing the selected plan and safe student presentation", () => {
    const before = courseContentHash(reviewedSegmentCourse()), result = deriveAdaptivePlan(input([addition()]));
    expect(result.template.questions).toHaveLength(16); expect(result.template.teacherCases.map(c => c.id)).toEqual(["R03", "X01", "X02", "X03"]);
    expect(() => validateReviewedCourse(result.template)).not.toThrow();
    expect(coursePreview(result.template).adaptivePlan).toEqual(result.plan);
    expect(coursePreview(result.template).steps.filter(step => result.mainline.includes(step.id as any)).every(step => step.usage === "core")).toBe(true);
    const student = studentStep(result.template, "G05")!;
    expect(student).not.toHaveProperty("teacher"); expect(student).not.toHaveProperty("parentScript"); expect(student.presentation!.instructionChunks.join("")).toContain("＝54");
    expect(student.prompt).not.toContain("＝55");
    result.plan.selectedSteps.push("R01"); expect(result.template.adaptivePlan!.selectedSteps).not.toContain("R01");
    expect(courseContentHash(reviewedSegmentCourse())).toBe(before);
    expect(createSegmentLessonPack().D04.instruction).toBeNull();
  });

  it("rejects arbitrary text, routes or versions in a reconstructed teaching selector", () => {
    const variant: TeachingVariant = { schemaVersion: 1, ruleVersion: "segment-adaptation-v1", route: "duplicate", mode: "show_first", density: "one_action" };
    expect(teachingVariantSchema.parse(variant)).toEqual(variant);
    for (const extra of [{ text: "custom answer" }, { schemaVersion: 2 }, { route: "mastered" }, { mode: "example_first" }]) expect(() => createAdaptiveSegmentPack({ ...variant, ...extra } as any)).toThrow();
    expect(() => createAdaptiveSegmentPack(variant, "I03" as any)).toThrow();
  });
});
