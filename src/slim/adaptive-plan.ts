import { AuthApiError } from "../auth/api.ts";
import { isCourseId } from "./reviewed-course-api.ts";

export type QuestionId = "D01" | "D02" | "D03" | "D04" | "G01" | "G02" | "G03" | "G04" | "G05" | "G06" | "I01" | "I02" | "I03" | "I04" | "R01" | "R02";
export type AdaptivePresentation = {
  preference: "try_first" | "show_first"; preferenceSource: "child" | "setting" | "learner_card" | "default";
  expressionPreference: "point" | "written"; expressionSource: "child" | "setting" | "learner_card" | "default";
  readingSupport: "self_read" | "adult_read" | "unknown"; density: "one_action" | "compact"; childIntro: string;
};
export type AdaptivePlan = {
  schemaVersion: 1; ruleVersion: "segment-adaptation-v1";
  route: "concept" | "duplicate" | "addition" | "enumeration" | "unobserved"; learnerCardVersion: number;
  selectedSteps: QuestionId[]; contextQuestionId: "I01" | "I02";
  evidenceRefs: { kind: "attempt" | "clarification"; id: string; questionId: "D01" | "D03" }[];
  reasons: string[]; skippedSteps: { questionId: QuestionId; reason: string }[];
  baseline: { status: "skipped" | "insufficient" | "observed"; sessionId: string | null; independentFirstAttemptIds: string[] };
  preservedEvidence: { capability: "C2" | "C3"; component: "coverage" | "unique_pairs"; claim: "component_observed"; attemptId: string; observation: string }[];
  assessment: { status: "available" | "unavailable" | "deferred"; questionId: "I01" | "I02" | null; reason: string; result: "not_yet_assessed"; exposure: { I01: "unseen" | "seen" | "unknown"; I02: "unseen" | "seen" | "unknown" } };
  presentation: AdaptivePresentation; startGate: { canStart: boolean; adultRequired: boolean; reason: string };
  teachingVariant: { schemaVersion: 1; ruleVersion: "segment-adaptation-v1"; route: AdaptivePlan["route"]; mode: "try_first" | "show_first"; density: "one_action" | "compact" };
  conclusion: string;
};
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 10000;
const choice = (v: unknown, choices: readonly string[]) => typeof v === "string" && choices.includes(v);
const questions = ["D01", "D02", "D03", "D04", "G01", "G02", "G03", "G04", "G05", "G06", "I01", "I02", "I03", "I04", "R01", "R02"];
function invalid(): never { throw new AuthApiError("invalid_response", "备课安排的回复不完整，请重新读取；你的填写仍然保留。"); }
export function parseAdaptivePresentation(v: unknown): AdaptivePresentation {
  if (!object(v) || !only(v, ["preference", "preferenceSource", "expressionPreference", "expressionSource", "readingSupport", "density", "childIntro"]) ||
      !choice(v.preference, ["try_first", "show_first"]) || !choice(v.preferenceSource, ["child", "setting", "learner_card", "default"]) ||
      !choice(v.expressionPreference, ["point", "written"]) || !choice(v.expressionSource, ["child", "setting", "learner_card", "default"]) ||
      !choice(v.readingSupport, ["self_read", "adult_read", "unknown"]) || !choice(v.density, ["one_action", "compact"]) || !text(v.childIntro)) return invalid();
  return structuredClone(v) as AdaptivePresentation;
}
/** Parent-only arrangement: never imported from the backend template or copied into child content. */
export function parseAdaptivePlan(v: unknown): AdaptivePlan {
  if (!object(v) || !only(v, ["schemaVersion", "ruleVersion", "route", "learnerCardVersion", "selectedSteps", "contextQuestionId", "evidenceRefs", "reasons", "skippedSteps", "baseline", "preservedEvidence", "assessment", "presentation", "startGate", "teachingVariant", "conclusion"]) ||
      v.schemaVersion !== 1 || v.ruleVersion !== "segment-adaptation-v1" || !choice(v.route, ["concept", "duplicate", "addition", "enumeration", "unobserved"]) || !Number.isSafeInteger(v.learnerCardVersion) || Number(v.learnerCardVersion) < 1 ||
      !Array.isArray(v.selectedSteps) || v.selectedSteps.length === 0 || v.selectedSteps.length > 16 || !v.selectedSteps.every((q) => choice(q, questions)) || new Set(v.selectedSteps).size !== v.selectedSteps.length || !choice(v.contextQuestionId, ["I01", "I02"]) ||
      !Array.isArray(v.reasons) || v.reasons.length === 0 || v.reasons.length > 30 || !v.reasons.every(text) || !text(v.conclusion)) return invalid();
  if (!Array.isArray(v.evidenceRefs) || v.evidenceRefs.length > 10 || !v.evidenceRefs.every((ref) => object(ref) && only(ref, ["kind", "id", "questionId"]) && choice(ref.kind, ["attempt", "clarification"]) && isCourseId(ref.id) && choice(ref.questionId, ["D01", "D03"]))) return invalid();
  if (!Array.isArray(v.skippedSteps) || v.skippedSteps.length > 16 || !v.skippedSteps.every((step) => object(step) && only(step, ["questionId", "reason"]) && choice(step.questionId, questions) && text(step.reason))) return invalid();
  const baseline = v.baseline;
  if (!object(baseline) || !only(baseline, ["status", "sessionId", "independentFirstAttemptIds"]) || !choice(baseline.status, ["skipped", "insufficient", "observed"]) || !(baseline.sessionId === null || isCourseId(baseline.sessionId)) || !Array.isArray(baseline.independentFirstAttemptIds) || baseline.independentFirstAttemptIds.length > 2 || !baseline.independentFirstAttemptIds.every(isCourseId)) return invalid();
  if (!Array.isArray(v.preservedEvidence) || v.preservedEvidence.length > 4 || !v.preservedEvidence.every((item) => object(item) && only(item, ["capability", "component", "claim", "attemptId", "observation"]) && choice(item.capability, ["C2", "C3"]) && choice(item.component, ["coverage", "unique_pairs"]) && item.claim === "component_observed" && isCourseId(item.attemptId) && text(item.observation))) return invalid();
  const assessment = v.assessment;
  if (!object(assessment) || !only(assessment, ["status", "questionId", "reason", "result", "exposure"]) || !choice(assessment.status, ["available", "unavailable", "deferred"]) || !(assessment.questionId === null || choice(assessment.questionId, ["I01", "I02"])) || !text(assessment.reason) || assessment.result !== "not_yet_assessed" || !object(assessment.exposure) || !only(assessment.exposure, ["I01", "I02"]) || ![assessment.exposure.I01, assessment.exposure.I02].every((e) => choice(e, ["unseen", "seen", "unknown"]))) return invalid();
  const presentation = parseAdaptivePresentation(v.presentation), gate = v.startGate, variant = v.teachingVariant;
  if (!object(gate) || !only(gate, ["canStart", "adultRequired", "reason"]) || typeof gate.canStart !== "boolean" || typeof gate.adultRequired !== "boolean" || !text(gate.reason) || !object(variant) || !only(variant, ["schemaVersion", "ruleVersion", "route", "mode", "density"]) || variant.schemaVersion !== 1 || variant.ruleVersion !== v.ruleVersion || variant.route !== v.route || variant.mode !== presentation.preference || variant.density !== presentation.density) return invalid();
  if ((assessment.status === "available") !== (assessment.questionId !== null) || assessment.questionId && !v.selectedSteps.includes(assessment.questionId)) return invalid();
  return structuredClone(v) as AdaptivePlan;
}
