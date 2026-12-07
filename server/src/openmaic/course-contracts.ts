import { z } from "zod";
import { SEGMENT_KNOWLEDGE_IDS, SEGMENT_KNOWLEDGE_STANDARD_VERSION } from "../teaching/knowledge-objectives.js";
import { enumerateSegments, segmentGraphSchema, type SegmentGraph } from "../teaching/segment-counting.js";
import { courseContentHash } from "../teaching/segment-course-template.js";

export const COURSE_SPEC_VERSION = "om-001.course.v1" as const;
export const TEACHING_BRIEF_VERSION = "om-001.brief.v1" as const;
export const CLASSROOM_PHASES = ["opening", "explanation", "action", "help", "report"] as const;
export type ClassroomPhase = typeof CLASSROOM_PHASES[number];
/** Once displayed, a remediation explanation is mathematical assistance to
 * its source task. Returning to the task cannot reset that exposure. */
export const REMEDIATION_QUALIFICATION = "E" as const;

const id = z.string().min(1).max(64).regex(/^[\p{L}\p{N}_-]+$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const shortText = z.string().trim().min(1).max(1000).refine(value => !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value));
const knowledgeId = z.enum(SEGMENT_KNOWLEDGE_IDS);
const pair = z.object({ from: id, to: id }).strict();
const basisSchema = z.object({
  kind: z.enum(["learner_card", "knowledge_evidence", "material", "unknown"]),
  ref: z.string().min(1).max(200),
}).strict();

/** Private intermediate planning output, not a child DTO or a second learner profile.
 * References are resolved against the frozen context by the OM-003 planner. */
export const teachingBriefSchema = z.object({
  schemaVersion: z.literal(TEACHING_BRIEF_VERSION),
  contextSha256: digest,
  goalKnowledgeIds: z.array(knowledgeId).min(1).max(2),
  startingPoint: z.enum(["diagnose", "segment_concept", "ordered_enumeration"]),
  presentation: z.object({
    readingSupport: z.enum(["self_read", "adult_read", "unknown"]),
    responseMode: z.enum(["point", "speak", "write", "unknown"]),
    density: z.enum(["one_action", "compact"]),
    sessionMinutes: z.number().int().min(5).max(60).nullable(),
  }).strict(),
  decisions: z.array(z.object({
    kind: z.enum(["starting_point", "representation", "pacing", "remediation", "transfer"]),
    decision: shortText,
    basis: z.array(basisSchema).min(1).max(20),
  }).strict()).min(1).max(15),
  plannedPath: z.array(z.enum(["diagnostic", "concept", "method", "practice", "transfer", "review"])).min(1).max(12),
}).strict().refine(brief => new Set(brief.goalKnowledgeIds).size === brief.goalKnowledgeIds.length, "目标知识点不能重复。");
export type TeachingBrief = z.infer<typeof teachingBriefSchema>;

/** A two-point AC demonstration precedes the marked three-point task. The
 * existing ordered/unique collinear graph checks also apply to this display. */
export const teachingGraphSchema = segmentGraphSchema.safeExtend({
  positions: z.array(segmentGraphSchema.shape.positions.element).min(2).max(12),
});

const taskBase = { id, prompt: shortText, graph: segmentGraphSchema };
export const segmentTaskSchema = z.discriminatedUnion("kind", [
  z.object({ ...taskBase, kind: z.literal("enumeration") }).strict(),
  z.object({ ...taskBase, kind: z.literal("count") }).strict(),
  z.object({ ...taskBase, kind: z.literal("endpoints"), target: pair }).strict(),
  z.object({ ...taskBase, kind: z.literal("same_segment"), first: pair, second: pair }).strict(),
]).superRefine((task, ctx) => {
  const ids = new Set(task.graph.positions.map(point => point.id));
  const targets = task.kind === "endpoints" ? [task.target] : task.kind === "same_segment" ? [task.first, task.second] : [];
  for (const target of targets) if (target.from === target.to || !ids.has(target.from) || !ids.has(target.to)) {
    ctx.addIssue({ code: "custom", message: "指定线段必须使用图中两个不同端点。" });
  }
});
export type SegmentTask = z.infer<typeof segmentTaskSchema>;

/** Help display levels are not evidence grades. Every actual display is still
 * acknowledged separately by the existing session service. */
const hintSchema = z.object({
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text: shortText,
  qualification: z.enum(["P", "E"]),
  exampleGraph: teachingGraphSchema.nullable(),
}).strict();
export const sourceReferenceSchema = z.object({
  id,
  materialId: z.uuid(),
  materialVersion: z.number().int().positive(),
  sourceSha256: digest,
  page: z.number().int().positive().nullable(),
  region: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().positive().max(1), height: z.number().positive().max(1) }).strict().refine(r => r.x + r.width <= 1 && r.y + r.height <= 1).nullable(),
  containsSolution: z.enum(["yes", "no", "unknown"]),
}).strict();

const openingStep = z.object({ id, phase: z.literal("opening"), text: shortText }).strict();
const explanationStep = z.object({
  id, phase: z.literal("explanation"), text: shortText, graph: teachingGraphSchema.nullable(),
  exposesTaskIds: z.array(id).max(20),
}).strict();
const actionStep = z.object({
  id, phase: z.literal("action"), purpose: z.enum(["diagnostic", "practice", "transfer", "review"]),
  task: segmentTaskSchema, sourceRefIds: z.array(id).min(1).max(10),
  hints: z.array(hintSchema).length(3),
}).strict();
const reportStep = z.object({ id, phase: z.literal("report") }).strict();
export const courseStepSchema = z.discriminatedUnion("phase", [openingStep, explanationStep, actionStep, reportStep]);
export type CourseStep = z.infer<typeof courseStepSchema>;
const remediationBranchSchema = z.object({
  id, fromTaskId: id, trigger: z.enum(["incorrect", "not_understood"]),
  steps: z.array(z.object({ id, text: shortText, graph: teachingGraphSchema.nullable() }).strict()).min(1).max(3),
  returnToTaskId: id,
}).strict();

/** Candidate content only. Passing this structural schema is NOT approval to
 * publish: arbitrary natural-language text still needs OM-004 source/math/
 * leakage review. Neither generated HTML nor model-supplied grades are allowed. */
export const courseSpecSchema = z.object({
  schemaVersion: z.literal(COURSE_SPEC_VERSION),
  id: z.uuid(), version: z.number().int().positive(), contextSha256: digest,
  title: shortText,
  brief: teachingBriefSchema,
  sourceReferences: z.array(sourceReferenceSchema).min(1).max(20),
  steps: z.array(courseStepSchema).min(3).max(30),
  remediationBranches: z.array(remediationBranchSchema).max(10).default([]),
}).strict().superRefine((course, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  if (course.contextSha256 !== course.brief.contextSha256) issue("教学规划与课程必须来自相同上下文。");
  if (new Set(course.steps.map(s => s.id)).size !== course.steps.length) issue("步骤 ID 必须唯一。");
  if (course.steps[0]?.phase !== "opening" || course.steps.at(-1)?.phase !== "report"
    || course.steps.filter(s => s.phase === "opening").length !== 1 || course.steps.filter(s => s.phase === "report").length !== 1) issue("课程必须从开场开始，以反馈结束。");
  const tasks = course.steps.filter(s => s.phase === "action");
  if (!tasks.length || new Set(tasks.map(s => s.task.id)).size !== tasks.length) issue("课程需要具有唯一 ID 的作答任务。");
  const taskIds = new Set(tasks.map(s => s.task.id));
  const sourceIds = new Set(course.sourceReferences.map(s => s.id));
  if (sourceIds.size !== course.sourceReferences.length) issue("资料引用 ID 必须唯一。");
  if (new Set(course.remediationBranches.map(branch => branch.id)).size !== course.remediationBranches.length) issue("补救分支 ID 必须唯一。");
  const branchTriggers = new Set<string>();
  for (const branch of course.remediationBranches) {
    if (!taskIds.has(branch.fromTaskId) || branch.returnToTaskId !== branch.fromTaskId) issue("补救只能从当前任务进入并返回同一任务。");
    if (new Set(branch.steps.map(step => step.id)).size !== branch.steps.length) issue("补救说明步骤必须唯一。");
    const trigger = `${branch.fromTaskId}:${branch.trigger}`;
    if (branchTriggers.has(trigger)) issue("同一任务触发条件只能选择一个补救分支。");
    branchTriggers.add(trigger);
  }
  for (const step of course.steps) {
    if (step.phase === "explanation" && step.exposesTaskIds.some(taskId => !taskIds.has(taskId))) issue("示范曝光必须引用本课实际任务。");
    if (step.phase !== "action") continue;
    if (step.sourceRefIds.some(source => !sourceIds.has(source))) issue("任务引用了未知来源。");
    if (step.hints.map(hint => hint.level).join() !== "1,2,3") issue("帮助必须按 1、2、3 层排列。");
    if (step.hints[2]?.qualification !== "E") issue("示例层帮助须保留示例辅助资格。");
    for (const mapping of taskObjectiveMappings(step.task)) if (!course.brief.goalKnowledgeIds.includes(mapping.knowledgeId)) issue("任务目标不在本课知识范围内。");
  }
});
export type CourseSpec = z.infer<typeof courseSpecSchema>;

/** Fixed objective mappings, not model-authored knowledge claims. A count or
 * reversed-name choice alone cannot prove enumeration method or full coverage. */
export function taskObjectiveMappings(raw: SegmentTask) {
  const task = segmentTaskSchema.parse(raw);
  const count = (criterionId: string, use: "scored" | "supporting") => ({ knowledgeId: "studyc-count-segments" as const, criterionId, use, standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION });
  if (task.kind === "enumeration") return [count("enumeration.valid_pairs", "scored"), count("enumeration.coverage", "scored"), count("enumeration.no_duplicates", "scored")];
  if (task.kind === "count") return [count("enumeration.total", "supporting")];
  if (task.kind === "same_segment") return [count("enumeration.no_duplicates", "supporting")];
  return [{ knowledgeId: "math-2a-u01-04" as const, criterionId: "segment.endpoints", use: "scored" as const, standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION }];
}

function pairIndices(graph: SegmentGraph, value: z.infer<typeof pair>) {
  return [graph.positions.findIndex(p => p.id === value.from), graph.positions.findIndex(p => p.id === value.to)].sort((a, b) => a - b);
}

/** Server-only answer derivation. No expected answer is accepted from the model. */
export function deriveTaskAssessment(raw: SegmentTask) {
  const task = segmentTaskSchema.parse(raw);
  const targets = task.kind === "endpoints" ? { endpoints: [task.target.from, task.target.to] }
    : task.kind === "same_segment" ? { choice: pairIndices(task.graph, task.first).join() === pairIndices(task.graph, task.second).join() ? "same" : "different" }
    : task.kind === "count" ? { total: enumerateSegments(task.graph).length }
    : { pairs: enumerateSegments(task.graph) };
  return { taskId: task.id, kind: task.kind, expected: targets, objectives: taskObjectiveMappings(task) };
}

function graphGeometry(graph: SegmentGraph) {
  const first = graph.positions[0]!.offset, span = graph.positions.at(-1)!.offset - first;
  return { orientation: graph.orientation, offsets: graph.positions.map(p => Math.round((p.offset - first) / span * 1_000_000)) };
}
export function taskSemanticFingerprint(raw: SegmentTask): string {
  const task = segmentTaskSchema.parse(raw);
  const target = task.kind === "endpoints" ? pairIndices(task.graph, task.target)
    : task.kind === "same_segment" ? [pairIndices(task.graph, task.first), pairIndices(task.graph, task.second)].sort((a, b) => a.join().localeCompare(b.join())) : null;
  return courseContentHash({ version: COURSE_SPEC_VERSION, kind: task.kind, geometry: graphGeometry(task.graph), target });
}
/** A variation label is only a candidate dimension. It does not establish
 * novelty, independence or mastery without the child's cross-course history. */
export function taskVariationFingerprint(raw: SegmentTask): string {
  const task = segmentTaskSchema.parse(raw), geometry = graphGeometry(task.graph);
  const interval = 1_000_000 / (geometry.offsets.length - 1);
  const equal = geometry.offsets.every((offset, index) => Math.abs(offset - interval * index) <= 1);
  return courseContentHash({ kind: task.kind, pointCount: geometry.offsets.length, orientation: geometry.orientation, spacing: equal ? "equal" : "unequal" });
}

/** Only a server-persisted quality decision may supply this argument. It is
 * deliberately separate from the generator's CourseSpec. This hash binding is
 * not authentication: never deserialize a child's/model's review as trusted. */
export interface TrustedCourseContentReview { status: "approved"; courseSha256: string }
const projectionAccessSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.enum(["opening", "explanation", "action", "report"]), stepId: id }).strict(),
  z.object({ phase: z.literal("help"), stepId: id, level: z.union([z.literal(1), z.literal(2), z.literal(3)]) }).strict(),
]);
export type CourseProjectionAccess = z.infer<typeof projectionAccessSchema>;

/** Call with the server's current session state, never an arbitrary requested
 * future step. Current-stage allowlisting excludes source scans/solutions,
 * private planning, answer keys and all unopened help/future content. */
export function projectCurrentCourseStep(raw: CourseSpec, rawAccess: CourseProjectionAccess, review: TrustedCourseContentReview) {
  const course = courseSpecSchema.parse(raw), access = projectionAccessSchema.parse(rawAccess);
  if (!review || review.status !== "approved" || review.courseSha256 !== courseContentHash(course)) throw new Error("course_content_not_reviewed");
  const step = course.steps.find(candidate => candidate.id === access.stepId);
  if (!step || (access.phase === "help" ? step.phase !== "action" : step.phase !== access.phase)) throw new Error("course_phase_mismatch");
  const base = { courseId: course.id, courseVersion: course.version, stepId: step.id, phase: access.phase };
  if (access.phase === "help" && step.phase === "action") {
    const hint = step.hints.find(h => h.level === access.level)!;
    return { ...base, taskId: step.task.id, level: hint.level, text: hint.text, exampleGraph: structuredClone(hint.exampleGraph), returnTo: { phase: "action" as const, stepId: step.id } };
  }
  if (step.phase === "opening") return { ...base, text: step.text };
  if (step.phase === "explanation") return { ...base, text: step.text, graph: structuredClone(step.graph) };
  if (step.phase === "report") return base; // Actual report is derived from persisted attempts, never generated prose.
  const task = step.task;
  return { ...base, task: {
    id: task.id, kind: task.kind, prompt: task.prompt, graph: structuredClone(task.graph),
    ...(task.kind === "endpoints" ? { target: { ...task.target } } : {}),
    ...(task.kind === "same_segment" ? { first: { ...task.first }, second: { ...task.second }, choices: ["same", "different"] as const } : {}),
  } };
}

/** Tutor content uses the same stage boundary. Trusted observed attempts and
 * actual help acknowledgements are appended by the teaching service, not here. */
export const projectTutorContext = projectCurrentCourseStep;

/** A bounded branch contains explanation only and returns to the original
 * task. The authoritative session chooses entry after the declared trigger. */
export function projectRemediationStep(raw: CourseSpec, access: { taskId: string; branchId: string; branchStepId: string }, review: TrustedCourseContentReview) {
  const course = courseSpecSchema.parse(raw);
  if (!review || review.status !== "approved" || review.courseSha256 !== courseContentHash(course)) throw new Error("course_content_not_reviewed");
  const branch = course.remediationBranches.find(candidate => candidate.id === access.branchId && candidate.fromTaskId === access.taskId);
  const step = branch?.steps.find(candidate => candidate.id === access.branchStepId);
  if (!branch || !step) throw new Error("course_remediation_mismatch");
  return { courseId: course.id, courseVersion: course.version, phase: "explanation" as const, taskId: access.taskId,
    branchId: branch.id, stepId: step.id, text: step.text, graph: structuredClone(step.graph), returnToTaskId: branch.returnToTaskId };
}

export const taskAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("enumeration"), pairs: z.array(pair).max(300) }).strict(),
  z.object({ kind: z.literal("count"), total: z.number().int().nonnegative().max(10000) }).strict(),
  z.object({ kind: z.literal("endpoints"), endpointIds: z.array(id).max(2) }).strict(),
  z.object({ kind: z.literal("same_segment"), choice: z.enum(["same", "different"]) }).strict(),
]);
const command = { clientRequestId: z.uuid(), sessionId: z.uuid(), expectedVersion: z.number().int().positive(), stepId: id, taskId: id };
/** Public command data only; server-generated timestamps/grades/exposure facts
 * cannot be supplied by the child or model. Runtime enforcement is OM-005. */
export const classroomCommandSchema = z.discriminatedUnion("kind", [
  z.object({ ...command, kind: z.literal("submit"), revision: z.number().int().nonnegative(), answer: taskAnswerSchema, adultHelp: z.enum(["none", "access_only", "math_hint", "answer", "unknown"]) }).strict(),
  z.object({ ...command, kind: z.literal("request_help"), level: z.union([z.literal(1), z.literal(2), z.literal(3)]) }).strict(),
  z.object({ ...command, kind: z.literal("ack_help"), deliveryId: z.uuid() }).strict(),
]);
export function parseTaskAnswer(task: SegmentTask, raw: unknown) {
  const definition = segmentTaskSchema.parse(task), answer = taskAnswerSchema.parse(raw);
  if (definition.kind !== answer.kind) throw new Error("task_answer_kind_mismatch");
  return answer;
}
/** Internal facts freeze assistance at submission time; later hints append new
 * events and must not rewrite an earlier submission's independence. */
export const assistanceFactSchema = z.object({
  deliveryId: z.uuid(), taskId: id, qualification: z.enum(["P", "E"]),
  source: z.enum(["reviewed_course", "model", "source_material", "corrective_feedback"]),
  issuedAt: z.iso.datetime(), displayedAt: z.iso.datetime().nullable(),
}).strict().refine(value => value.displayedAt === null || Date.parse(value.displayedAt) >= Date.parse(value.issuedAt), "帮助展示不能早于发送。");

/** Stage contract only. Persistence, current revision/passed checks and atomic
 * transitions belong to the existing authoritative classroom service. */
export function isAllowedClassroomTransition(from: ClassroomPhase, to: ClassroomPhase): boolean {
  const allowed: Record<ClassroomPhase, readonly ClassroomPhase[]> = {
    opening: ["explanation", "action", "report"], explanation: ["explanation", "action", "report"],
    action: ["help", "explanation", "action", "report"], help: ["help", "action", "report"], report: [],
  };
  return allowed[from]?.includes(to) ?? false;
}
