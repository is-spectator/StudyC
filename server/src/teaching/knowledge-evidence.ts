import { z } from "zod";
import {
  SEGMENT_KNOWLEDGE_IDS, SEGMENT_KNOWLEDGE_STANDARD_VERSION, SEGMENT_QUESTION_EVIDENCE,
  type SegmentCheck, type SegmentQuestionEvidenceMapping,
} from "./knowledge-objectives.js";
import type { LessonChecks } from "./lesson-session-contracts.js";
import type { SegmentQuestionId } from "./segment-lesson-pack.js";

const uuid = z.string().uuid();
const version = z.number().int().min(1).max(2147483647);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const questionIds = Object.keys(SEGMENT_QUESTION_EVIDENCE) as [SegmentQuestionId, ...SegmentQuestionId[]];
const checkValues = {
  coverage: ["unobserved", "incomplete", "complete"], deduplication: ["unobserved", "unique", "repeated"],
  validity: ["unobserved", "valid", "invalid"], groups: ["unobserved", "correct", "incorrect"],
  total: ["unobserved", "correct", "incorrect"], addition: ["unobserved", "correct", "incorrect"],
  endpoints: ["unobserved", "correct", "incorrect"], between: ["unobserved", "correct", "incorrect"],
  sameSegment: ["unobserved", "correct", "incorrect"], explanation: ["unobserved", "recorded"],
} as const;
export const segmentEvidenceChecksSchema = z.object({
  coverage: z.enum(checkValues.coverage).optional(), deduplication: z.enum(checkValues.deduplication).optional(),
  validity: z.enum(checkValues.validity).optional(), groups: z.enum(checkValues.groups).optional(),
  total: z.enum(checkValues.total).optional(), addition: z.enum(checkValues.addition).optional(),
  endpoints: z.enum(checkValues.endpoints).optional(), between: z.enum(checkValues.between).optional(),
  sameSegment: z.enum(checkValues.sameSegment).optional(), explanation: z.enum(checkValues.explanation).optional(),
}).strict();
export const evidenceHelpSchema = z.object({
  adultHelp: z.enum(["none", "access_only", "math_hint", "answer", "unknown"]),
  acknowledgedLevel: z.enum(["I", "P", "E"]), pendingDelivery: z.boolean(),
  priorQuestionSeen: z.boolean(), priorGraphSeen: z.boolean(),
  priorExposureLevel: z.enum(["none", "seen", "P", "E", "unknown"]),
  independence: z.enum(["I", "P", "E", "unknown"]),
}).strict();

/** Server-built evidence contract. Ownership must be checked against the source rows by the reader. */
export const knowledgeEvidenceSchema = z.object({
  schemaVersion: z.literal(1), standardVersion: z.literal(SEGMENT_KNOWLEDGE_STANDARD_VERSION),
  userId: uuid, learnerId: uuid, knowledgeId: z.enum(SEGMENT_KNOWLEDGE_IDS), criterionId: z.string(),
  source: z.object({
    kind: z.literal("segment_lesson_attempt"), attemptId: uuid, attemptNumber: version,
    sessionId: uuid, courseId: uuid, courseVersion: version,
    questionId: z.enum(questionIds), questionVersion: z.literal(1),
    contextQuestionId: z.enum(["I01", "I02"]).nullable(),
    courseContentSha256: hash, questionFingerprint: hash, graphFingerprint: hash.nullable(),
    // Read from the original submitted response.pairs.length, never inferred
    // from an empty-list grader's vacuously true validity/uniqueness checks.
    submittedPairCount: z.number().int().min(0).max(300).nullable().default(null),
    submittedAt: z.string().datetime({ offset: true }),
  }).strict(),
  check: z.enum(Object.keys(checkValues) as [SegmentCheck, ...SegmentCheck[]]),
  checks: segmentEvidenceChecksSchema,
  grader: z.literal("segment-rules.v1"),
  quality: z.enum(["valid", "invalid_input", "recognition_uncertain", "grading_uncertain"]),
  help: evidenceHelpSchema,
}).strict().superRefine((value, ctx) => {
  const question = SEGMENT_QUESTION_EVIDENCE[value.source.questionId];
  const target = question.checks[value.check];
  if (!target || target.use === "excluded" || target.knowledgeId !== value.knowledgeId || target.criterionId !== value.criterionId) {
    ctx.addIssue({ code: "custom", path: ["criterionId"], message: "题目评分项与知识目标不匹配。" });
  }
  if (value.checks[value.check] === undefined || Object.keys(value.checks).some(check => !Object.hasOwn(question.checks, check))) {
    ctx.addIssue({ code: "custom", path: ["checks"], message: "评分项不属于该题目，或缺少原始结果。" });
  }
  if (question.contextQuestionIds.length ? !question.contextQuestionIds.includes(value.source.contextQuestionId as "I01" | "I02") : value.source.contextQuestionId !== null) {
    ctx.addIssue({ code: "custom", path: ["source", "contextQuestionId"], message: "上下文题目不匹配。" });
  }
  if (question.responseKind !== "sum_check" && value.source.graphFingerprint === null) {
    ctx.addIssue({ code: "custom", path: ["source", "graphFingerprint"], message: "图形任务必须保留实际图形指纹。" });
  }
});
export type KnowledgeEvidence = z.infer<typeof knowledgeEvidenceSchema>;
export type EvidenceOutcome = "correct" | "incorrect" | "unobserved" | "ungraded";

/** Interpret only the specific check. No final-answer-to-method inference is allowed. */
export function segmentCheckOutcome(questionId: SegmentQuestionId, check: SegmentCheck, checks: LessonChecks, facts?: { submittedPairCount: number | null }): EvidenceOutcome {
  const mapping = SEGMENT_QUESTION_EVIDENCE[questionId]?.checks[check], value = checks[check];
  if (!mapping || mapping.use === "excluded") return "ungraded";
  if (value === undefined || value === "unobserved") return "unobserved";
  if (mapping.use === "ungraded" || value === "recorded") return "ungraded";
  // A child may add then withdraw every pair. The old grader keeps the empty
  // submitted list and reports validity=valid; that is not a demonstrated pair.
  if (check === "validity" && (!Number.isInteger(facts?.submittedPairCount) || (facts?.submittedPairCount ?? 0) <= 0 || facts!.submittedPairCount! > 300)) return "unobserved";
  // One submitted pair can be unique without demonstrating complete, valid enumeration.
  if (check === "deduplication" && value === "unique" && (checks.coverage !== "complete" || checks.validity !== "valid")) return "unobserved";
  return ["correct", "complete", "unique", "valid"].includes(value) ? "correct" : "incorrect";
}

export type EvidenceExclusion = "unscored" | "unobserved" | "invalid_quality" | "answer_exposed" | "help_unknown" | "math_hint" | "repeated_attempt" | "prior_exposure" | "same_task_followup";
export interface EvidenceEligibility {
  outcome: EvidenceOutcome;
  observed: boolean;
  independent: boolean;
  helpLevel: "I" | "P" | "E" | "unknown";
  reasons: EvidenceExclusion[];
  taskFamilyId: string;
  taskBasisQuestionId: SegmentQuestionId;
  /** A dimension to compare with history, never a finding that transfer occurred. */
  variationDimensions: SegmentQuestionEvidenceMapping["variationDimensions"];
  followupCandidate: boolean;
}

/** Pure eligibility for a single observation; no state transition, scores or database writes. */
export function classifyKnowledgeEvidence(raw: unknown): EvidenceEligibility {
  const evidence = knowledgeEvidenceSchema.parse(raw), question = SEGMENT_QUESTION_EVIDENCE[evidence.source.questionId];
  const help = evidence.help, reasons: EvidenceExclusion[] = [];
  const knownAnswer = [help.acknowledgedLevel, help.independence, help.priorExposureLevel, question.minimumMathHelp].includes("E") || help.adultHelp === "answer";
  const uncertain = help.adultHelp === "unknown" || help.pendingDelivery || help.independence === "unknown" || help.priorExposureLevel === "unknown";
  const knownHint = [help.acknowledgedLevel, help.independence, help.priorExposureLevel, question.minimumMathHelp].includes("P") || help.adultHelp === "math_hint";
  const helpLevel = knownAnswer ? "E" : uncertain ? "unknown" : knownHint ? "P" : "I";
  const outcome = segmentCheckOutcome(evidence.source.questionId, evidence.check, evidence.checks, { submittedPairCount: evidence.source.submittedPairCount });
  if (outcome === "ungraded") reasons.push("unscored");
  if (outcome === "unobserved") reasons.push("unobserved");
  if (evidence.quality !== "valid") reasons.push("invalid_quality");
  if (helpLevel === "E") reasons.push("answer_exposed");
  if (helpLevel === "unknown") reasons.push("help_unknown");
  if (helpLevel === "P") reasons.push("math_hint");
  if (evidence.source.attemptNumber !== 1) reasons.push("repeated_attempt");
  if (help.priorQuestionSeen || help.priorGraphSeen || help.priorExposureLevel !== "none") reasons.push("prior_exposure");
  if (!question.isNewTaskCandidate) reasons.push("same_task_followup");
  const observed = evidence.quality === "valid" && (outcome === "correct" || outcome === "incorrect");
  return {
    outcome, observed, independent: observed && reasons.length === 0, helpLevel, reasons,
    taskFamilyId: question.taskFamilyId,
    taskBasisQuestionId: evidence.source.contextQuestionId ?? evidence.source.questionId,
    variationDimensions: question.variationDimensions, followupCandidate: question.followupCandidate,
  };
}
