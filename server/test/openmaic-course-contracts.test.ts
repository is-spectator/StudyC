import { describe, expect, it } from "vitest";
import {
  assistanceFactSchema, CLASSROOM_PHASES, classroomCommandSchema, COURSE_SPEC_VERSION,
  courseSpecSchema, deriveTaskAssessment, isAllowedClassroomTransition, parseTaskAnswer,
  projectCurrentCourseStep, projectRemediationStep, projectTutorContext, REMEDIATION_QUALIFICATION, segmentTaskSchema, taskObjectiveMappings,
  taskSemanticFingerprint, taskVariationFingerprint, TEACHING_BRIEF_VERSION,
  teachingBriefSchema, teachingGraphSchema, type CourseSpec, type SegmentTask,
} from "../src/openmaic/course-contracts.js";
import { segmentGraph } from "../src/teaching/segment-counting.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";

const hash = "a".repeat(64);
const uuid = "00000000-0000-4000-8000-000000000001";
function task(kind: "enumeration" | "count" = "enumeration"): SegmentTask {
  return { id: "find", kind, prompt: "找出图中不同的线段。", graph: segmentGraph(["A", "B", "C"]) };
}
function fixture(): CourseSpec {
  return courseSpecSchema.parse({
    schemaVersion: COURSE_SPEC_VERSION, id: uuid, version: 1, contextSha256: hash, title: "线段发现课",
    brief: {
      schemaVersion: TEACHING_BRIEF_VERSION, contextSha256: hash, goalKnowledgeIds: ["math-2a-u01-04", "studyc-count-segments"],
      startingPoint: "segment_concept", presentation: { readingSupport: "unknown", responseMode: "point", density: "one_action", sessionMinutes: null },
      decisions: [{ kind: "starting_point", decision: "私有观察：先确认长段。", basis: [{ kind: "knowledge_evidence", ref: "attempt-private-123" }] }],
      plannedPath: ["concept", "practice", "transfer"],
    },
    sourceReferences: [{ id: "original", materialId: uuid, materialVersion: 1, sourceSha256: hash, page: 1, region: null, containsSolution: "yes" }],
    steps: [
      { id: "start", phase: "opening", text: "一起找找线段。" },
      { id: "explain", phase: "explanation", text: "先看看两端的位置。", graph: { orientation: "horizontal", positions: [{ id: "A", label: "A", offset: 0 }, { id: "C", label: "C", offset: 1 }] }, exposesTaskIds: ["find"] },
      { id: "practice", phase: "action", purpose: "practice", task: task(), sourceRefIds: ["original"], hints: [
        { level: 1, text: "先看两端。", qualification: "P", exampleGraph: null },
        { level: 2, text: "选一个起点，再找另一端。", qualification: "P", exampleGraph: null },
        { level: 3, text: "另一个小例子：两个标记也能选成一对。", qualification: "E", exampleGraph: null },
      ] },
      { id: "fresh", phase: "action", purpose: "transfer", task: { ...task("count"), id: "future", prompt: "未来题不应提前出现。" }, sourceRefIds: ["original"], hints: [
        { level: 1, text: "未来提示一。", qualification: "P", exampleGraph: null },
        { level: 2, text: "未来提示二。", qualification: "P", exampleGraph: null },
        { level: 3, text: "未来示例。", qualification: "E", exampleGraph: null },
      ] },
      { id: "end", phase: "report" },
    ],
  });
}
const reviewed = (course: CourseSpec) => ({ status: "approved" as const, courseSha256: courseContentHash(course) });

describe("OM-001 bounded course and brief contracts", () => {
  it("keeps the two-point demonstration distinct from scored marked-point tasks", () => {
    const course = fixture(), explanation = course.steps[1]!;
    expect(explanation.phase).toBe("explanation");
    if (explanation.phase !== "explanation") throw Error("fixture");
    expect(teachingGraphSchema.safeParse(explanation.graph).success).toBe(true);
    expect(segmentTaskSchema.safeParse({ ...task(), graph: explanation.graph }).success).toBe(false);
    const invalid = structuredClone(explanation.graph)!;
    invalid.positions[1]!.offset = 0;
    expect(teachingGraphSchema.safeParse(invalid).success).toBe(false);
  });
  it.each(["mastered", "correct", "html", "script", "parentDescription", "expectedAnswer"])("rejects model-injected %s fields", key => {
    expect(courseSpecSchema.safeParse({ ...fixture(), [key]: true }).success).toBe(false);
    expect(segmentTaskSchema.safeParse({ ...task(), [key]: true }).success).toBe(false);
  });
  it("rejects a knowledge tag outside the registered segment objectives", () => {
    const raw = { ...fixture().brief, goalKnowledgeIds: ["model-invented-math"] };
    expect(teachingBriefSchema.safeParse(raw).success).toBe(false);
  });
  it("binds the brief to the exact course context and disallows duplicate objectives", () => {
    const course = fixture(); course.brief.contextSha256 = "b".repeat(64);
    expect(courseSpecSchema.safeParse(course).success).toBe(false);
    expect(teachingBriefSchema.safeParse({ ...fixture().brief, goalKnowledgeIds: ["studyc-count-segments", "studyc-count-segments"] }).success).toBe(false);
  });
  it("rejects duplicate task and source identities, dangling references and wrong help levels", () => {
    const duplicate = fixture(); const next = duplicate.steps[3]!;
    if (next.phase !== "action") throw Error("fixture");
    next.task.id = "find";
    expect(courseSpecSchema.safeParse(duplicate).success).toBe(false);
    const source = fixture(); source.sourceReferences.push(source.sourceReferences[0]!);
    expect(courseSpecSchema.safeParse(source).success).toBe(false);
    const dangling = fixture(); const action = dangling.steps[2]!;
    if (action.phase !== "action") throw Error("fixture");
    action.sourceRefIds = ["missing"];
    expect(courseSpecSchema.safeParse(dangling).success).toBe(false);
    action.sourceRefIds = ["original"]; action.hints[2]!.qualification = "P";
    expect(courseSpecSchema.safeParse(dangling).success).toBe(false);
    const exposure = fixture(); const explain = exposure.steps[1]!;
    if (explain.phase !== "explanation") throw Error("fixture");
    explain.exposesTaskIds = ["missing"];
    expect(courseSpecSchema.safeParse(exposure).success).toBe(false);
  });
  it("requires a real start, tasks and a terminal report, with no generated summary claims", () => {
    const course = fixture(); course.steps.reverse();
    expect(courseSpecSchema.safeParse(course).success).toBe(false);
    expect(courseSpecSchema.safeParse({ ...fixture(), steps: [{ id: "start", phase: "opening", text: "开始" }, { id: "explain", phase: "explanation", text: "看看", graph: null, exposesTaskIds: [] }, { id: "end", phase: "report" }] }).success).toBe(false);
    const report = fixture(); Object.assign(report.steps.at(-1)!, { text: "孩子已经完全掌握。" });
    expect(courseSpecSchema.safeParse(report).success).toBe(false);
  });
  it("does not mistake structural validity for natural-language content review", () => {
    const course = fixture(); const opening = course.steps[0]!;
    if (opening.phase !== "opening") throw Error("fixture");
    opening.text = "未经审核的文本可能包含答案 55。";
    expect(courseSpecSchema.safeParse(course).success).toBe(true);
    expect(() => projectCurrentCourseStep(course, { phase: "opening", stepId: "start" }, undefined!)).toThrow("course_content_not_reviewed");
  });
  it("bounds remediation to explanatory steps returning to the same task", () => {
    const course = fixture();
    course.remediationBranches = [{ id: "look_again", fromTaskId: "find", trigger: "incorrect", steps: [{ id: "notice", text: "看看两端之间有没有其他标记。", graph: null }], returnToTaskId: "find" }];
    expect(courseSpecSchema.safeParse(course).success).toBe(true);
    expect(REMEDIATION_QUALIFICATION).toBe("E");
    const projected = projectRemediationStep(course, { taskId: "find", branchId: "look_again", branchStepId: "notice" }, reviewed(course));
    expect(projected).toMatchObject({ phase: "explanation", taskId: "find", returnToTaskId: "find" });
    expect(JSON.stringify(projected)).not.toContain("未来");
    expect(() => projectRemediationStep(course, { taskId: "future", branchId: "look_again", branchStepId: "notice" }, reviewed(course))).toThrow("course_remediation_mismatch");
    course.remediationBranches[0]!.returnToTaskId = "future";
    expect(courseSpecSchema.safeParse(course).success).toBe(false);
    course.remediationBranches[0]!.returnToTaskId = "find";
    course.remediationBranches.push(structuredClone(course.remediationBranches[0]!));
    expect(courseSpecSchema.safeParse(course).success).toBe(false);
  });
});

describe("server-derived segment assessment and semantic identity", () => {
  it.each([[3, 3], [4, 6], [11, 55], [12, 66]])("derives %i points as %i pairs without trusting a model key", (points, expected) => {
    const graph = segmentGraph(Array.from({ length: points! }, (_, index) => `P${index}`));
    expect(deriveTaskAssessment({ ...task("count"), graph }).expected).toEqual({ total: expected });
    expect(deriveTaskAssessment({ ...task(), graph }).expected.pairs).toHaveLength(expected!);
  });
  it("derives endpoints and reversed-pair equivalence, rejects invalid target endpoints", () => {
    const definition = { id: "same", kind: "same_segment" as const, prompt: "这两个名字指的是同一段吗？", graph: task().graph, first: { from: "A", to: "C" }, second: { from: "C", to: "A" } };
    expect(deriveTaskAssessment(definition).expected).toEqual({ choice: "same" });
    expect(deriveTaskAssessment({ ...definition, second: { from: "A", to: "B" } }).expected).toEqual({ choice: "different" });
    expect(() => deriveTaskAssessment({ ...definition, second: { from: "A", to: "Z" } })).toThrow();
    expect(() => deriveTaskAssessment({ ...definition, second: { from: "A", to: "A" } })).toThrow();
    expect(deriveTaskAssessment({ id: "endpoints", kind: "endpoints", prompt: "选出 AC 两端。", graph: task().graph, target: { from: "A", to: "C" } }).expected).toEqual({ endpoints: ["A", "C"] });
  });
  it("does not map count or method-like choice to complete enumeration or method evidence", () => {
    expect(taskObjectiveMappings(task("count"))).toMatchObject([{ criterionId: "enumeration.total", use: "supporting" }]);
    expect(taskObjectiveMappings(task()).map(mapping => mapping.criterionId)).not.toContain("enumeration.method");
  });
  it("does not manufacture novelty through labels, ids, prompts or translated/scaled positions", () => {
    const before = task();
    const after = { ...before, id: "renamed", prompt: "换个说法", graph: segmentGraph(["X", "Y", "Z"], "horizontal", [0.1, 0.5, 0.9]) };
    expect(taskSemanticFingerprint(after)).toBe(taskSemanticFingerprint(before));
    expect(taskVariationFingerprint(after)).toBe(taskVariationFingerprint(before));
  });
  it("normalizes target names and direction while preserving the actual target", () => {
    const before: SegmentTask = { ...task(), kind: "endpoints", target: { from: "A", to: "C" } };
    const after: SegmentTask = { ...before, graph: segmentGraph(["X", "Y", "Z"]), target: { from: "Z", to: "X" } };
    expect(taskSemanticFingerprint(after)).toBe(taskSemanticFingerprint(before));
    expect(taskSemanticFingerprint({ ...after, target: { from: "X", to: "Y" } })).not.toBe(taskSemanticFingerprint(before));
  });
  it("keeps meaningful geometry dimensions and does not treat every spacing tweak as a new variation", () => {
    const equal = task(), unequal = { ...task(), graph: segmentGraph(["A", "B", "C"], "horizontal", [0, 0.1, 1]) };
    const tweaked = { ...unequal, graph: segmentGraph(["D", "E", "F"], "horizontal", [0, 0.2, 1]) };
    expect(taskSemanticFingerprint(unequal)).not.toBe(taskSemanticFingerprint(equal));
    expect(taskVariationFingerprint(unequal)).not.toBe(taskVariationFingerprint(equal));
    expect(taskVariationFingerprint(tweaked)).toBe(taskVariationFingerprint(unequal));
  });
});

describe("current-stage disclosure", () => {
  it("only projects the current task, excluding all source, planning and future content", () => {
    const course = fixture(), projection = projectCurrentCourseStep(course, { phase: "action", stepId: "practice" }, reviewed(course));
    expect(projection).toEqual({ courseId: uuid, courseVersion: 1, stepId: "practice", phase: "action", task: task() });
    const text = JSON.stringify(projection);
    for (const secret of ["sourceReferences", "containsSolution", "sourceSha256", "contextSha256", "未来", "私有", "attempt-private", "hints", "expected", "objectives"]) expect(text).not.toContain(secret);
    expect(projectTutorContext(course, { phase: "action", stepId: "practice" }, reviewed(course))).toEqual(projection);
  });
  it("only discloses the help level already opened and a return target", () => {
    const course = fixture(), projection = projectCurrentCourseStep(course, { phase: "help", stepId: "practice", level: 1 }, reviewed(course));
    expect(projection).toMatchObject({ phase: "help", taskId: "find", level: 1, text: "先看两端。", returnTo: { phase: "action", stepId: "practice" } });
    expect(JSON.stringify(projection)).not.toContain("选一个起点");
    expect(JSON.stringify(projection)).not.toContain("另一个小例子");
  });
  it("does not include course title or source scans in opening/report, and makes a detached projection", () => {
    const course = fixture();
    expect(projectCurrentCourseStep(course, { phase: "report", stepId: "end" }, reviewed(course))).toEqual({ courseId: uuid, courseVersion: 1, stepId: "end", phase: "report" });
    expect(projectCurrentCourseStep(course, { phase: "opening", stepId: "start" }, reviewed(course))).toEqual({ courseId: uuid, courseVersion: 1, stepId: "start", phase: "opening", text: "一起找找线段。" });
    const projected = projectCurrentCourseStep(course, { phase: "action", stepId: "practice" }, reviewed(course));
    if (!("task" in projected) || !projected.task) throw Error("projection");
    projected.task.graph.positions[0]!.label = "changed";
    const step = course.steps[2]!;
    expect(step.phase === "action" && step.task.graph.positions[0]!.label).toBe("A");
  });
  it("rejects stale approval, absent steps, and wrong phase access", () => {
    const course = fixture(), review = reviewed(course);
    course.title = "changed";
    expect(() => projectCurrentCourseStep(course, { phase: "opening", stepId: "start" }, review)).toThrow("course_content_not_reviewed");
    expect(() => projectCurrentCourseStep(course, { phase: "action", stepId: "missing" }, reviewed(course))).toThrow("course_phase_mismatch");
    expect(() => projectCurrentCourseStep(course, { phase: "help", stepId: "explain", level: 1 }, reviewed(course))).toThrow("course_phase_mismatch");
  });
});

describe("revision and assistance contracts, without a second runtime", () => {
  const submission = { kind: "submit", clientRequestId: uuid, sessionId: uuid, expectedVersion: 1, stepId: "practice", taskId: "find", revision: 0, answer: { kind: "enumeration", pairs: [{ from: "A", to: "C" }] }, adultHelp: "unknown" };
  it("accepts only raw revisioned answers, rejects grades, mastery and forged evidence", () => {
    expect(classroomCommandSchema.safeParse(submission).success).toBe(true);
    for (const key of ["correct", "mastered", "submittedAt", "helpLevel", "independent", "knowledgeStatus"]) expect(classroomCommandSchema.safeParse({ ...submission, [key]: true }).success).toBe(false);
    expect(classroomCommandSchema.safeParse({ ...submission, revision: -1 }).success).toBe(false);
    expect(() => parseTaskAnswer(task(), { kind: "count", total: 3 })).toThrow("task_answer_kind_mismatch");
  });
  it("keeps contradictory raw pairs available for grading rather than silently deduplicating", () => {
    expect(parseTaskAnswer(task(), { kind: "enumeration", pairs: [{ from: "A", to: "B" }, { from: "B", to: "A" }, { from: "A", to: "A" }] })).toMatchObject({ pairs: [{ from: "A", to: "B" }, { from: "B", to: "A" }, { from: "A", to: "A" }] });
    expect(parseTaskAnswer(task("count"), { kind: "count", total: 67 })).toEqual({ kind: "count", total: 67 });
  });
  it("separates help issuance from display acknowledgement and rejects backwards timestamps", () => {
    const issued = { deliveryId: uuid, taskId: "find", qualification: "P", source: "reviewed_course", issuedAt: "2026-12-06T01:00:00.000Z", displayedAt: null };
    expect(assistanceFactSchema.parse(issued).displayedAt).toBeNull();
    expect(assistanceFactSchema.safeParse({ ...issued, displayedAt: "2026-12-06T00:59:59.000Z" }).success).toBe(false);
    expect(assistanceFactSchema.safeParse({ ...issued, displayedAt: "2026-12-06T01:00:01.000Z" }).success).toBe(true);
    expect(classroomCommandSchema.safeParse({ kind: "ack_help", clientRequestId: uuid, sessionId: uuid, expectedVersion: 1, stepId: "practice", taskId: "find", deliveryId: uuid, displayedAt: "2026-12-06T01:00:01.000Z" }).success).toBe(false);
  });
  it("represents five states with help as a returning branch and a terminal report", () => {
    expect(CLASSROOM_PHASES).toEqual(["opening", "explanation", "action", "help", "report"]);
    expect(isAllowedClassroomTransition("action", "help")).toBe(true);
    expect(isAllowedClassroomTransition("help", "action")).toBe(true);
    expect(isAllowedClassroomTransition("opening", "help")).toBe(false);
    for (const phase of CLASSROOM_PHASES) expect(isAllowedClassroomTransition("report", phase)).toBe(false);
    for (const phase of ["opening", "explanation", "action", "help"] as const) expect(isAllowedClassroomTransition(phase, "report")).toBe(true);
  });
});
