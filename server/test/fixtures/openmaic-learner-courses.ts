import type { LearnerFields } from "../../src/services/learner.js";
import { EMPTY_LEARNER_FIELDS } from "../../src/services/learner.js";
import { courseContentHash } from "../../src/teaching/segment-course-template.js";
import { segmentGraph } from "../../src/teaching/segment-counting.js";
import {
  COURSE_SPEC_VERSION, TEACHING_BRIEF_VERSION, courseSpecSchema,
  type CourseSpec, type CourseStep, type SegmentTask, type TeachingBrief,
} from "../../src/openmaic/course-contracts.js";

/** Hand-authored contract examples, NOT generated courses or diagnosed children.
 * The two profiles belong to different synthetic accounts. OM-003 must later
 * derive decisions from verified records rather than importing these examples. */
export function learnerCourseFixture(variant: "concept" | "method") {
  const concept = variant === "concept";
  const ownerId = `10000000-0000-4000-8000-00000000000${concept ? 1 : 2}`;
  const learnerId = `20000000-0000-4000-8000-00000000000${concept ? 1 : 2}`;
  const card: LearnerFields = {
    ...EMPTY_LEARNER_FIELDS, nickname: concept ? "小禾" : "小宇", ageMonths: concept ? 84 : 96,
    readingSupport: concept ? "adult_read" : "self_read", responseMode: "point",
    sessionMinutes: 10, language: "zh-CN", presentationPreference: concept ? "example_first" : "try_first",
    parentDescription: "仅供合同测试的家长私有描述，不向孩子或课堂助手透传。",
  };
  const source = { body: "原图分成10份，解析写着1+2+3+4+5+6+7+8+9+10=55条。", exposure: "unknown" };
  const simulatedObservation = concept ? "排除跨过中间点的长段，须用短任务进一步核查。" : "接受长段，但随机枚举有遗漏与重复。";
  const contextSha256 = courseContentHash({ ownerId, learnerId, card, source, simulatedObservation });
  const brief: TeachingBrief = {
    schemaVersion: TEACHING_BRIEF_VERSION, contextSha256,
    goalKnowledgeIds: concept ? ["math-2a-u01-04", "studyc-count-segments"] : ["studyc-count-segments"],
    startingPoint: concept ? "segment_concept" : "ordered_enumeration",
    presentation: { readingSupport: card.readingSupport!, responseMode: "point", density: "one_action", sessionMinutes: 10 },
    decisions: [
      { kind: "starting_point", decision: simulatedObservation, basis: [{ kind: "knowledge_evidence", ref: `${variant}-synthetic-observation` }] },
      { kind: "representation", decision: concept ? "用两点到三点的变化展示长段，配合读题。" : "用固定起点和反向命名对比解释重复。", basis: [{ kind: "learner_card", ref: `${learnerId}:v1` }] },
      { kind: "transfer", decision: "不等距新图检查迁移；这只是合同样例，是否独立仍需历史检查。", basis: [{ kind: "unknown", ref: "transfer-not-yet-observed" }] },
    ],
    plannedPath: concept ? ["concept", "diagnostic", "practice", "transfer"] : ["method", "diagnostic", "practice", "transfer"],
  };
  const abc = segmentGraph(["A", "B", "C"]), abcd = segmentGraph(["A", "B", "C", "D"]);
  const transfer = segmentGraph(["E", "F", "G", "H"], "horizontal", [0, 0.16, 0.63, 1]);
  const ac = { orientation: "horizontal" as const, positions: [{ id: "A", label: "A", offset: 0 }, { id: "C", label: "C", offset: 1 }] };
  const hints = [
    { level: 1 as const, text: "先看看两端的位置，想一想你已经记录了什么。", qualification: "P" as const, exampleGraph: null },
    { level: 2 as const, text: "可以选定一个起点，按同一个方向检查，再换下一个起点。", qualification: "P" as const, exampleGraph: null },
    { level: 3 as const, text: "看小例子：标记之间可以连出一条长段。回到自己的图，再试试看。", qualification: "E" as const, exampleGraph: ac },
  ];
  const action = (id: string, task: SegmentTask, purpose: "diagnostic" | "practice" | "transfer"): CourseStep => ({
    id, phase: "action", purpose, task, hints: structuredClone(hints), sourceRefIds: ["uploaded-problem"],
  });
  const steps: CourseStep[] = [
    { id: "welcome", phase: "opening", text: concept ? "今天一起发现藏在图里的长短线段。" : "今天试着有顺序地找线段。" },
    ...(concept ? [
      { id: "before-middle-point", phase: "explanation" as const, text: "先看看 A 到 C 之间的这条线。", graph: ac, exposesTaskIds: ["identify-endpoints"] },
      { id: "after-middle-point", phase: "explanation" as const, text: "在中间加上 B，两端仍在原来的位置。", graph: abc, exposesTaskIds: ["identify-endpoints", "practice-pairs"] },
      action("try-concept", { id: "identify-endpoints", kind: "endpoints", prompt: "请指出图中这条长段的两个端点。", graph: abc, target: { from: "A", to: "C" } }, "diagnostic"),
    ] : [
      { id: "fixed-start", phase: "explanation" as const, text: "固定一个起点向右找，再换下一个起点。反过来读同一对端点，不会多出一条线。", graph: abcd, exposesTaskIds: ["reversed-name", "practice-pairs"] },
      action("try-method", { id: "reversed-name", kind: "same_segment", prompt: "AB 和 BA 表示同一条还是不同的线？", graph: abcd, first: { from: "A", to: "B" }, second: { from: "B", to: "A" } }, "diagnostic"),
    ]),
    action("practice", { id: "practice-pairs", kind: "enumeration", prompt: "试着记录图里不同的线段。", graph: concept ? abc : abcd }, "practice"),
    action("new-diagram", { id: "transfer-pairs", kind: "enumeration", prompt: "换一幅图，请自己找一找不同的线段。", graph: transfer }, "transfer"),
    { id: "feedback", phase: "report" },
  ];
  const course: CourseSpec = courseSpecSchema.parse({
    schemaVersion: COURSE_SPEC_VERSION, id: `30000000-0000-4000-8000-00000000000${concept ? 1 : 2}`,
    version: 1, contextSha256, title: concept ? "发现长线段" : "有顺序地找线段", brief,
    sourceReferences: [{ id: "uploaded-problem", materialId: `40000000-0000-4000-8000-00000000000${concept ? 1 : 2}`, materialVersion: 1, sourceSha256: courseContentHash(source.body), page: null, region: null, containsSolution: "yes" }],
    steps,
  });
  return { ownerId, learnerId, card, source, simulatedObservation, course };
}
