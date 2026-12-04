import type { LessonChecks } from "./lesson-session-contracts.js";
import type { SegmentQuestionId, SegmentResponseKind } from "./segment-lesson-pack.js";

/** This version describes what can be observed. It does not decide mastery. */
export const SEGMENT_KNOWLEDGE_STANDARD_VERSION = "ks-001.segment.v1" as const;
export const SEGMENT_KNOWLEDGE_IDS = ["math-2a-u01-04", "studyc-count-segments"] as const;
export type SegmentKnowledgeId = (typeof SEGMENT_KNOWLEDGE_IDS)[number];
export type SegmentCriterionId =
  | "segment.endpoints" | "segment.interior" | "segment.straight_finite" | "segment.distinguish_lines"
  | "enumeration.valid_pairs" | "enumeration.coverage" | "enumeration.no_duplicates"
  | "enumeration.method" | "enumeration.group_counts" | "enumeration.total" | "enumeration.addition";
/** A registered standard, shared by trusted source adapters. A free-form model
 * tag is not a standard and must never be accepted at a public write boundary. */
export interface KnowledgeCriterionDefinition {
  id: string;
  label: string;
  observableTarget: string;
  required: boolean;
  assessmentCoverage: "available" | "partial" | "not_assessed";
  limitation: string;
}
export interface KnowledgeObjectiveDefinition {
  knowledgeId: string;
  title: string;
  standardVersion: string;
  criteria: readonly KnowledgeCriterionDefinition[];
}
export interface KnowledgeCriterion extends KnowledgeCriterionDefinition {
  id: SegmentCriterionId;
}
export interface KnowledgeObjective extends KnowledgeObjectiveDefinition {
  knowledgeId: SegmentKnowledgeId;
  title: string;
  standardVersion: typeof SEGMENT_KNOWLEDGE_STANDARD_VERSION;
  criteria: readonly KnowledgeCriterion[];
}

export const SEGMENT_KNOWLEDGE_OBJECTIVES: readonly KnowledgeObjective[] = [
  {
    knowledgeId: "math-2a-u01-04", title: "认识线段", standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION,
    criteria: [
      { id: "segment.endpoints", label: "辨认两个端点", observableTarget: "对指定线段准确指出两个端点。", required: true, assessmentCoverage: "available", limitation: "端点题只检查指定图中的两个位置，不能代表已理解所有线的区别。" },
      { id: "segment.interior", label: "区分端点与中间标记", observableTarget: "指出线段跨过的中间标记，知道中间标记不会自动变成所选线段的端点。", required: true, assessmentCoverage: "available", limitation: "没有列出某条长线段，不能直接归因为概念误解；须用端点或中间位置题核查。" },
      { id: "segment.straight_finite", label: "理解直且长度有限", observableTarget: "能辨认线段是直的、有两个端点且长度有限。", required: true, assessmentCoverage: "not_assessed", limitation: "当前题册只有主线段图，没有覆盖弯曲线或无限延伸的对照任务。" },
      { id: "segment.distinguish_lines", label: "辨认线段与其他线", observableTarget: "在包含线段、直线、射线的图中辨认线段，并说明端点差异。", required: true, assessmentCoverage: "not_assessed", limitation: "现有 D02/G01 的端点正确不能代替线段、直线、射线的对照验证。" },
    ],
  },
  {
    knowledgeId: "studyc-count-segments", title: "有序数线段", standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION,
    criteria: [
      { id: "enumeration.valid_pairs", label: "选择有效的两个端点", observableTarget: "记录的每一条线段都由图中两个不同标记位置确定。", required: true, assessmentCoverage: "available", limitation: "仅针对这次提交的端点对，不推断完整的线段概念。" },
      { id: "enumeration.coverage", label: "找全不同线段", observableTarget: "提交的端点对覆盖图中全部不同线段。", required: true, assessmentCoverage: "available", limitation: "只报总数，不构成完整枚举证据。" },
      { id: "enumeration.no_duplicates", label: "不重复计算", observableTarget: "完整枚举时每对端点只记一次，并能辨别 AB 与 BA 表示同一条线段。", required: true, assessmentCoverage: "partial", limitation: "D04 只核对同一线段的判断；部分列表的 unique 不代表完整枚举没有重复。" },
      { id: "enumeration.method", label: "说明或操作展示计数顺序", observableTarget: "用自己的话或可核对的操作过程说明怎样有顺序地找全、怎样避免重复。", required: true, assessmentCoverage: "not_assessed", limitation: "当前 explanation 只记录是否表达；groupCounts 只核对分组数量，pairEvents 尚未按顺序方法评分。" },
      { id: "enumeration.group_counts", label: "核对指定分组的数量", observableTarget: "按给定的向前分组核对各起点能连接的数量。", required: false, assessmentCoverage: "available", limitation: "给定分组支架不证明孩子自发选择了枚举方法。" },
      { id: "enumeration.total", label: "记录总数", observableTarget: "给出与图中线段数量一致的总数。", required: false, assessmentCoverage: "available", limitation: "总数正确不证明端点理解、完整枚举或方法正确。" },
      { id: "enumeration.addition", label: "核对本次加总", observableTarget: "把自己记录的各组数量正确相加，或核对给定和式。", required: false, assessmentCoverage: "available", limitation: "加总单独观察；不能用一次加总结果点亮整个加法知识点，也不能连带否定已经找全的线段。" },
    ],
  },
];

export type SegmentCheck = keyof LessonChecks;
export interface CheckEvidenceMapping {
  knowledgeId: SegmentKnowledgeId | null;
  criterionId: SegmentCriterionId | null;
  use: "scored" | "supporting" | "ungraded" | "excluded";
  scope: string;
}
export interface SegmentQuestionEvidenceMapping {
  questionId: SegmentQuestionId;
  questionVersion: 1;
  responseKind: SegmentResponseKind;
  taskFamilyId: string;
  /** Contextual follow-ups share the earlier task and are not independent new tasks. */
  contextQuestionIds: readonly ("I01" | "I02")[];
  isNewTaskCandidate: boolean;
  minimumMathHelp: "I" | "P" | "E";
  variationDimensions: readonly ("point_count" | "orientation" | "spacing" | "labels")[];
  followupCandidate: boolean;
  checks: Partial<Record<SegmentCheck, CheckEvidenceMapping>>;
  limitation: string;
}
const concept = (criterionId: SegmentCriterionId, scope: string): CheckEvidenceMapping => ({ knowledgeId: "math-2a-u01-04", criterionId, use: "scored", scope });
const count = (criterionId: SegmentCriterionId, scope: string, use: CheckEvidenceMapping["use"] = "scored"): CheckEvidenceMapping => ({ knowledgeId: "studyc-count-segments", criterionId, use, scope });
const enumerationChecks = (): SegmentQuestionEvidenceMapping["checks"] => ({
  coverage: count("enumeration.coverage", "实际提交的端点对是否覆盖全图。"),
  validity: count("enumeration.valid_pairs", "实际提交的端点对是否合法；原始列表为空或条数未知时不形成正向证据。"),
  deduplication: count("enumeration.no_duplicates", "重复为明确局部反证；unique 必须同时有完整、合法枚举才可作正向证据。"),
  groups: count("enumeration.group_counts", "只核对显式给出的向前分组数量。", "supporting"),
  total: count("enumeration.total", "只核对图形总数。", "supporting"),
  addition: count("enumeration.addition", "只核对总数是否等于提交的组数之和。", "supporting"),
  explanation: count("enumeration.method", "recorded 仅表示已表达，未判断方法正确。", "ungraded"),
});
const endpoints = (): SegmentQuestionEvidenceMapping["checks"] => ({
  endpoints: concept("segment.endpoints", "指定线段的两个端点。"),
  between: concept("segment.interior", "指定线段跨过的中间标记。"),
});
function mapping(questionId: SegmentQuestionId, responseKind: SegmentResponseKind, taskFamilyId: string, options: Partial<Omit<SegmentQuestionEvidenceMapping, "questionId" | "questionVersion" | "responseKind" | "taskFamilyId">> = {}): SegmentQuestionEvidenceMapping {
  return { questionId, questionVersion: 1, responseKind, taskFamilyId, contextQuestionIds: [], isNewTaskCandidate: true, minimumMathHelp: "I", variationDimensions: [], followupCandidate: false, checks: enumerationChecks(), limitation: "任务标签不证明发生了迁移；必须结合该孩子此前的题目、图形与答案曝光记录。", ...options };
}
export const SEGMENT_QUESTION_EVIDENCE: Readonly<Record<SegmentQuestionId, SegmentQuestionEvidenceMapping>> = {
  D01: mapping("D01", "enumeration", "segment.pair_enumeration.v1"),
  D02: mapping("D02", "endpoints", "segment.named_endpoints.v1", { checks: endpoints() }),
  D03: mapping("D03", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["point_count", "labels"] }),
  D04: mapping("D04", "same_segment", "segment.reversed_names.v1", { checks: { sameSegment: count("enumeration.no_duplicates", "只核对 AB 与 BA 是否同一线段，不是完整列表去重。", "supporting") } }),
  G01: mapping("G01", "endpoints", "segment.named_endpoints.v1", { checks: endpoints(), minimumMathHelp: "E", limitation: "本步含端点示范，不作独立成功。" }),
  G02: mapping("G02", "grouping", "segment.given_forward_groups.v1", { minimumMathHelp: "E", limitation: "本步给出分组及示范，不能证明孩子自发掌握枚举顺序。" }),
  G03: mapping("G03", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["spacing", "point_count", "labels"] }),
  G04: mapping("G04", "grouping", "segment.given_forward_groups.v1", { minimumMathHelp: "E", limitation: "带有 55 解析的原题回看；不作为新图或独立掌握验证。" }),
  G05: mapping("G05", "sum_check", "segment.given_sum_check.v1", { checks: {
    total: count("enumeration.addition", "只判断给定和式的结果，不能证明枚举或一般加法能力。", "supporting"),
    explanation: { knowledgeId: null, criterionId: null, use: "excluded", scope: "计算过程仅记录，尚无推理正确性评分。" },
  } }),
  G06: mapping("G06", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["orientation", "labels"] }),
  I01: mapping("I01", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["point_count", "labels"] }),
  I02: mapping("I02", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["point_count", "labels"], limitation: "备用图规模不同，不声明与 I01 严格等难；是否新颖需核对个人曝光。" }),
  I03: mapping("I03", "explanation", "segment.enumeration_reflection.v1", { contextQuestionIds: ["I01", "I02"], isNewTaskCandidate: false, checks: { explanation: count("enumeration.method", "同图追问只记录表达，不能作为第二份独立任务或方法正确证据。", "ungraded") } }),
  I04: mapping("I04", "grouping", "segment.given_forward_groups.v1", { contextQuestionIds: ["I01", "I02"], isNewTaskCandidate: false, minimumMathHelp: "P", limitation: "沿用 I01/I02 图且提供分组策略，不能倒算前题独立成功。" }),
  R01: mapping("R01", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["orientation", "point_count", "labels"], followupCandidate: true, limitation: "后续题标签不证明实际间隔或首次方向迁移；需要历史记录验证。" }),
  R02: mapping("R02", "enumeration", "segment.pair_enumeration.v1", { variationDimensions: ["spacing", "labels"], followupCandidate: true, limitation: "课堂已出现五位置图；不能仅换标签就认定全新数量迁移。" }),
};

export function knowledgeObjective(knowledgeId: string): KnowledgeObjective | null {
  return SEGMENT_KNOWLEDGE_OBJECTIVES.find(objective => objective.knowledgeId === knowledgeId) ?? null;
}

/** Used by KS-002 to expose missing coverage before any aggregate can claim mastery. */
export function unassessedRequiredCriteria(knowledgeId: string): readonly KnowledgeCriterion[] {
  return knowledgeObjective(knowledgeId)?.criteria.filter(criterion => criterion.required && criterion.assessmentCoverage === "not_assessed") ?? [];
}
