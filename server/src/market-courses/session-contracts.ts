import { z } from "zod";
import { reviewedMarketSourceSchema, type ReviewedCoursePackage, type ReviewedMarketSource } from "./contracts.js";
import type { CourseContextSnapshot } from "../openmaic/context-contracts.js";
import type { LearnerFields } from "../services/learner.js";
import { practiceDraftSchema } from "./practice.js";

export const REVIEWED_CLASSROOM_VERSION = "mkt-002.classroom.v1" as const;
export function hasReviewedClassroomRuntime(value: unknown): boolean {
  return !!value && typeof value === "object" && "schemaVersion" in value && value.schemaVersion === REVIEWED_CLASSROOM_VERSION;
}
export const reviewedStepNames = ["opening", "check", "teaching", "practice", "transfer", "report"] as const;
export type ReviewedStepName = typeof reviewedStepNames[number];
export type TeachingPath = "standard" | "supplement";
export type PathDecision = { path: TeachingPath; reason: "knowledge_needs_practice" | "knowledge_mastered" | "unknown_diagnose_first" | "diagnostic_incorrect" | "diagnostic_assisted" | "diagnostic_independence_unknown" | "diagnostic_independent_correct" };
export type RelatedKnowledge = { knowledgeId: string; status: "unknown" | "needs_practice" | "mastered"; assessmentAvailable: boolean };

/** Pure policy over VERIFIED server evidence. This is never an HTTP input. */
export function chooseInitialPath(entries: RelatedKnowledge[]): PathDecision {
  if (entries.some(e => e.assessmentAvailable && e.status === "needs_practice")) return { path: "supplement", reason: "knowledge_needs_practice" };
  if (entries.length > 0 && entries.every(e => e.assessmentAvailable && e.status === "mastered")) return { path: "standard", reason: "knowledge_mastered" };
  return { path: "standard", reason: "unknown_diagnose_first" };
}
export function chooseDiagnosticPath(initial: PathDecision, attempts: { correct: boolean; helpLevel: string }[], helpShown: boolean): PathDecision {
  if (attempts.some(a => !a.correct)) return { path: "supplement", reason: "diagnostic_incorrect" };
  if (helpShown || attempts.some(a => a.helpLevel === "P" || a.helpLevel === "E")) return { path: "supplement", reason: "diagnostic_assisted" };
  if (attempts.some(a => a.helpLevel !== "I")) return { path: "supplement", reason: "diagnostic_independence_unknown" };
  return initial.path === "supplement" ? initial : { path: "standard", reason: "diagnostic_independent_correct" };
}

const uuid = z.uuid().transform(s => s.toLowerCase());
const positive = z.number().int().min(1).max(2147483646);
const revision = z.number().int().min(0).max(2147483646);
export const reviewedStartSchema = z.object({ clientRequestId: uuid, source: reviewedMarketSourceSchema }).strict();
// Drafts retain incomplete/invalid numeric input so resuming never silently loses work.
const rawNumber = z.string().max(16).refine(s => !/[\u0000-\u001f\u007f-\u009f]/.test(s));
export const reviewedDraftSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reference_choice"), choiceId: z.enum(["whole", "base", "outside"]).nullable() }).strict(),
  z.object({ kind: z.literal("area_fraction"), figureId: z.enum(["A", "B", "C"]).nullable(), numerator: rawNumber, denominator: rawNumber }).strict(),
  z.object({ kind: z.literal("formula_fraction"), operation: z.enum(["add", "multiply", "divide"]).nullable(), numerator: rawNumber, denominator: rawNumber }).strict(),
]);
export type ReviewedDraft = z.infer<typeof reviewedDraftSchema>;
export const draftStateSchema = z.object({ revision, answer: reviewedDraftSchema.nullable() }).strict();
const base = z.object({ clientRequestId: uuid, expectedVersion: positive, stepId: z.string().min(1).max(120) });
const adultHelp = z.enum(["none", "access_only", "math_hint", "answer", "unknown"]);
const practiceBase = base.extend({ practiceId: uuid, draftRevision: revision });
export const selectPracticeSchema = base.extend({ direction: z.enum(["harder", "easier", "adapt", "original"]), practiceId: uuid.nullable(), draftRevision: revision.nullable(), proposal: z.unknown().optional() }).strict();
export const reviewedActionSchema = z.discriminatedUnion("action", [
  base.extend({ action: z.literal("save_draft"), draftRevision: revision, answer: reviewedDraftSchema.nullable() }).strict(),
  base.extend({ action: z.literal("submit"), draftRevision: revision, answer: reviewedDraftSchema, adultHelp: adultHelp.optional() }).strict(),
  base.extend({ action: z.literal("ack_help"), deliveryId: uuid }).strict(),
  practiceBase.extend({ action: z.literal("practice_save_draft"), answer: practiceDraftSchema.nullable() }).strict(),
  practiceBase.extend({ action: z.literal("practice_submit"), answer: practiceDraftSchema, adultHelp: adultHelp.optional() }).strict(),
  practiceBase.extend({ action: z.literal("practice_request_help") }).strict(),
  practiceBase.extend({ action: z.literal("practice_ack_help"), deliveryId: uuid }).strict(),
  ...(["next", "request_help", "pause", "resume", "finish"] as const).map(action => base.extend({ action: z.literal(action) }).strict()),
]);
export type ReviewedAction = z.infer<typeof reviewedActionSchema>;
export type ReviewedReceipt = { clientRequestId: string; action: "start" | "select_practice" | ReviewedAction["action"]; sessionVersion: number; appliedAt: string };
export interface ReviewedSessionPlan {
  schemaVersion: typeof REVIEWED_CLASSROOM_VERSION;
  visibility: "server_private";
  ownerId: string;
  source: ReviewedMarketSource;
  release: ReviewedCoursePackage;
  learner: { id: string; cardVersion: number | null; fields: LearnerFields; cardSha256: string };
  knowledge: CourseContextSnapshot["knowledge"];
  relatedKnowledge: RelatedKnowledge[];
  initialDecision: PathDecision;
  presentation: { density: "compact" | "one_action"; readingSupport: LearnerFields["readingSupport"] };
}
