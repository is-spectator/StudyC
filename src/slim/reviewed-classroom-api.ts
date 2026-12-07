import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { isClassroomId } from "./course-market-api.ts";
export const REVIEWED_RUNTIME = "mkt-002.classroom.v1";
export const reviewedSteps = ["opening", "check", "teaching", "practice", "transfer", "report"] as const;
export type StepName = typeof reviewedSteps[number];
export type Fraction = { numerator: number; denominator: number };
export type ReviewedDraft = { kind: "reference_choice"; choiceId: "whole" | "base" | "outside" | null }
  | { kind: "area_fraction"; figureId: "A" | "B" | "C" | null; numerator: string; denominator: string }
  | { kind: "formula_fraction"; operation: "add" | "multiply" | "divide" | null; numerator: string; denominator: string };
export type Diagram = { rows: number; columns: number; indexing: "row_major"; baseCells: number[]; figures: { id: "A" | "B" | "C"; label: string; selectedCells: number[] }[] };
export type ReviewedTask = { id: string; title: string; prompt: string; wholePortion: Fraction; partPortion: Fraction; mathOperation?: "divide" } & (
  { kind: "reference_choice"; options: { id: "whole" | "base" | "outside"; label: string }[] }
  | { kind: "area_fraction"; diagram: Diagram }
  | { kind: "formula_fraction"; operations: ("add" | "multiply" | "divide")[] });
export type ReviewedStep = { id: string; name: StepName; phase: string; title: string; task?: ReviewedTask; objectives?: string[]; teaching?: { example: { wholePortion: Fraction; partPortion: Fraction; mathOperation?: "divide" }; text: string[] }; notice?: string };
export type ReviewedDelivery = { id: string; helpId: string; ordinal: number | null; level: "P" | "E"; text: string; status: "issued" | "acknowledged"; source: "reviewed_course" | "model"; createdAt: string; acknowledgedAt: string | null };
export type PracticeDraft = { kind: "nested_fraction"; referenceId: "whole" | "vegetable" | "tomato" | null; operation: "multiply" | "add" | "divide" | null; numerator: string; denominator: string };
export type NativeDraft = ReviewedDraft | PracticeDraft;
export type ReviewedPractice = {
  id: string; sourceStepId: string; source: { variantId: string; version: number; contentSha256: string; graderVersion: string }; direction: "harder" | "easier" | "adapt";
  task: { id: string; kind: "nested_fraction"; title: string; prompt: string; factors: { numerator: number; denominator: number; label: string }[];
    referencePrompt: string; referenceOptions: { id: "whole" | "vegetable" | "tomato"; label: string }[]; operations: ("multiply" | "add" | "divide")[];
    diagram: { rows: number; columns: number; layers: { id: string; label: string; cells: number[] }[] };
    wholeLabel?: string; answerPrompt?: string; presentation?: { mode: "guided" | "standard"; focus: "reference" | "calculation" | "transfer" };
    mathOperation?: "divide"; measurementUnit?: "升" | "米" | "千克"; groupLabel?: "瓶" | "段" | "袋" };
  draft: { revision: number; answer: PracticeDraft | null };
  attempts: { id: string; practiceId: string; stepId: string; number: number; first: boolean; answer: PracticeDraft; grade: { status: "correct" | "incorrect"; checks: Record<string, "correct" | "incorrect">; feedback: string }; helpLevel: "I" | "P" | "E" | "unknown"; createdAt: string }[];
  deliveries: ReviewedDelivery[];
  capabilities: { canSaveDraft: boolean; canSubmit: boolean; canRequestHelp: boolean; canClose: boolean };
};
export type ReviewedSession = {
  runtime: typeof REVIEWED_RUNTIME; id: string; courseId: string; courseVersion: number; title: string;
  source: { kind: "reviewed_market_course"; courseId: string; releaseId: string; version: number; contentSha256: string };
  learnerId: string; learnerCardVersion: number | null; version: number; status: "active" | "paused" | "completed";
  stepIndex: number; stepCount: number; adaptation: { path: "standard" | "supplement"; reason: string; selectedAfterDiagnosis: boolean };
  presentation: { density: "compact" | "one_action"; readingSupport: "self_read" | "adult_read" | null };
  currentStep: ReviewedStep | null; draft: { revision: number; answer: ReviewedDraft | null };
  attempts: { id: string; stepId: string; number: number; first: boolean; answer: ReviewedDraft; grade: { status: "correct" | "incorrect"; checks: Record<string, "correct" | "incorrect">; feedback: string }; helpLevel: "I" | "P" | "E" | "unknown"; createdAt: string }[];
  deliveries: ReviewedDelivery[];
  progress: { attemptedTasks: number; totalTasks: number; submissionCount: number; acknowledgedHints: number };
  capabilities: { canSaveDraft: boolean; canSubmit: boolean; canNext: boolean; canRequestHelp: boolean; canPause: boolean; canResume: boolean; canFinish: boolean };
  createdAt: string; updatedAt: string; completedAt: string | null;
  practice?: ReviewedPractice | null;
};
export type AdultHelp = "none" | "access_only" | "math_hint" | "answer" | "unknown";
export type ReviewedAction = { clientRequestId: string; expectedVersion: number; stepId: string } & (
  { action: "save_draft"; draftRevision: number; answer: ReviewedDraft | null }
  | { action: "submit"; draftRevision: number; answer: ReviewedDraft; adultHelp?: AdultHelp }
  | { action: "ack_help"; deliveryId: string }
  | { action: "next" | "request_help" | "pause" | "resume" | "finish" }
  | { action: "practice_save_draft"; practiceId: string; draftRevision: number; answer: PracticeDraft | null }
  | { action: "practice_submit"; practiceId: string; draftRevision: number; answer: PracticeDraft; adultHelp?: AdultHelp }
  | { action: "practice_request_help"; practiceId: string; draftRevision: number }
  | { action: "practice_ack_help"; practiceId: string; draftRevision: number; deliveryId: string }
  | { action: "select_practice"; direction: "harder" | "easier" | "original"; practiceId: string | null; draftRevision: number | null });
export type ReviewedResult = { session: ReviewedSession; receipt: { clientRequestId: string; action: ReviewedAction["action"] | "start"; sessionVersion: number; appliedAt: string }; replayed?: boolean; changed?: boolean; reason?: string };
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, names: string[]) => Object.keys(v).length === names.length && names.every(n => Object.hasOwn(v, n));
const exact = (v: unknown, names: string[]): v is Record<string, unknown> => obj(v) && keys(v, names);
const integer = (v: unknown, min = 0, max = 2147483646): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const text = (v: unknown, max = 6000): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const date = (v: unknown) => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
const raw = (v: unknown) => typeof v === "string" && v.length <= 16 && !/[\u0000-\u001f\u007f-\u009f]/.test(v);
const one = (v: unknown, values: unknown[]) => values.includes(v);
const list = (v: unknown, validate: (value: unknown) => boolean, max = 100) => Array.isArray(v) && v.length <= max && v.every(validate);
function fraction(v: unknown): boolean { return exact(v, ["numerator", "denominator"]) && integer(v.numerator, 1, 99) && integer(v.denominator, 2, 99) && v.numerator < v.denominator; }
function invalid(): never { throw new AuthApiError("invalid_response", "课堂回复不完整，原输入仍保留。请重新核对。"); }
export function validReviewedDraft(v: unknown): v is ReviewedDraft {
  if (!obj(v)) return false;
  if (v.kind === "reference_choice") return keys(v, ["kind", "choiceId"]) && one(v.choiceId, [null, "whole", "base", "outside"]);
  const field = v.kind === "area_fraction" ? "figureId" : v.kind === "formula_fraction" ? "operation" : null;
  return !!field && keys(v, ["kind", field, "numerator", "denominator"]) && one(v[field], v.kind === "area_fraction" ? [null, "A", "B", "C"] : [null, "add", "multiply", "divide"]) && raw(v.numerator) && raw(v.denominator);
}
export function validPracticeDraft(v: unknown): v is PracticeDraft {
  return exact(v, ["kind", "referenceId", "operation", "numerator", "denominator"]) && v.kind === "nested_fraction" &&
    one(v.referenceId, [null, "whole", "vegetable", "tomato"]) && one(v.operation, [null, "multiply", "add", "divide"]) && raw(v.numerator) && raw(v.denominator);
}
function validDelivery(d: unknown): boolean {
  return exact(d, ["id", "helpId", "ordinal", "level", "text", "status", "source", "createdAt", "acknowledgedAt"]) && isClassroomId(d.id) && text(d.helpId, 120) && one(d.source, ["reviewed_course", "model"]) && (d.source === "model" ? d.ordinal === null : integer(d.ordinal, 1, 3)) && one(d.level, ["P", "E"]) && text(d.text) && one(d.status, ["issued", "acknowledged"]) && date(d.createdAt) && (d.status === "issued" ? d.acknowledgedAt === null : date(d.acknowledgedAt));
}
export function validReviewedPractice(v: unknown, stepId: unknown): v is ReviewedPractice {
  if (!exact(v, ["id", "sourceStepId", "source", "direction", "task", "draft", "attempts", "deliveries", "capabilities"]) || !isClassroomId(v.id) || v.sourceStepId !== stepId || !one(v.direction, ["harder", "easier", "adapt"])) return false;
  const s = v.source, t = v.task;
  if (!exact(s, ["variantId", "version", "contentSha256", "graderVersion"]) || !text(s.variantId, 80) || !integer(s.version, 1, 3) || typeof s.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(s.contentSha256) || !text(s.graderVersion, 100)) return false;
  const division = s.version === 3;
  if (!obj(t) || !keys(t, ["id", "kind", "title", "prompt", "factors", "referencePrompt", "referenceOptions", "operations", "diagram", ...["wholeLabel", "answerPrompt", "presentation"].filter(k => Object.hasOwn(t, k)), ...(division ? ["mathOperation", "measurementUnit", "groupLabel"] : [])]) || !text(t.id, 80) || t.kind !== "nested_fraction" || !text(t.title, 2000) || !text(t.prompt, 2000) || !text(t.referencePrompt, 2000)) return false;
  if (s.version >= 2 && !["wholeLabel", "answerPrompt", "presentation"].every(k => Object.hasOwn(t, k))) return false;
  if (division && (s.graderVersion !== "reviewed-division-fraction.v1" || t.mathOperation !== "divide" || !one(t.measurementUnit, ["升", "米", "千克"]) || t.groupLabel !== ({ "升": "瓶", "米": "段", "千克": "袋" } as Record<string, string>)[String(t.measurementUnit)])) return false;
  if (Object.hasOwn(t, "wholeLabel") && !text(t.wholeLabel, 200) || Object.hasOwn(t, "answerPrompt") && !text(t.answerPrompt, 2000) || Object.hasOwn(t, "presentation") && (!exact(t.presentation, ["mode", "focus"]) || !one(t.presentation.mode, ["guided", "standard"]) || !one(t.presentation.focus, ["reference", "calculation", "transfer"]))) return false;
  if (!Array.isArray(t.factors) || t.factors.length < 2 || t.factors.length > 3 || !t.factors.every(f => exact(f, ["numerator", "denominator", "label"]) && integer(f.numerator, 1, 99) && integer(f.denominator, 2, 99) && f.numerator < f.denominator && text(f.label, 200))) return false;
  if (!Array.isArray(t.referenceOptions) || t.referenceOptions.length < 2 || t.referenceOptions.length > 3 || !t.referenceOptions.every(o => exact(o, ["id", "label"]) && one(o.id, ["whole", "vegetable", "tomato"]) && text(o.label, 200)) || new Set(t.referenceOptions.map(o => o.id)).size !== t.referenceOptions.length || JSON.stringify(t.operations) !== '["multiply","add","divide"]') return false;
  const d = t.diagram;
  if (!exact(d, ["rows", "columns", "layers"]) || !integer(d.rows, 1, 12) || !integer(d.columns, 1, 12) || !Array.isArray(d.layers) || d.layers.length < 1 || d.layers.length > 3 || !d.layers.every(l => exact(l, ["id", "label", "cells"]) && text(l.id, 80) && text(l.label, 200) && Array.isArray(l.cells) && l.cells.length > 0 && l.cells.length <= Number(d.rows) * Number(d.columns) && l.cells.every(c => integer(c, 0, Number(d.rows) * Number(d.columns) - 1)) && new Set(l.cells).size === l.cells.length)) return false;
  if (new Set(d.layers.map(l => l.id)).size !== d.layers.length || !t.referenceOptions.some(o => o.id === "whole")) return false;
  if (division) {
    if (t.factors.length !== 2 || d.rows !== 1 || d.layers.length !== 2 || d.layers[0].id !== "total" || d.layers[1].id !== "unit" || !t.referenceOptions.some(o => o.id === "vegetable")) return false;
    for (let i = 0; i < 2; i++) if (d.layers[i].cells.length * t.factors[i].denominator !== d.columns * t.factors[i].numerator) return false;
    const count = t.factors[0].numerator * t.factors[1].denominator / (t.factors[0].denominator * t.factors[1].numerator);
    if (!integer(count, 2, 12)) return false;
  } else {
    if (d.layers.length !== t.factors.length - 1) return false;
    let parentCells: number[] = Array.from({ length: d.rows * d.columns }, (_, i) => i);
    for (let i = 0; i < d.layers.length; i++) {
      const layer = d.layers[i], factor = t.factors[i];
      if (!layer.cells.every((c: number) => parentCells.includes(c)) || layer.cells.length * factor.denominator !== parentCells.length * factor.numerator) return false;
      parentCells = layer.cells;
    }
  }
  if (!exact(v.draft, ["revision", "answer"]) || !integer(v.draft.revision) || !(v.draft.answer === null || validPracticeDraft(v.draft.answer))) return false;
  if (!list(v.attempts, a => exact(a, ["id", "practiceId", "stepId", "number", "first", "answer", "grade", "helpLevel", "createdAt"]) && isClassroomId(a.id) && a.practiceId === v.id && a.stepId === stepId && integer(a.number, 1, 50) && a.first === (a.number === 1) && validPracticeDraft(a.answer) && exact(a.grade, ["status", "checks", "feedback"]) && one(a.grade.status, ["correct", "incorrect"]) && obj(a.grade.checks) && Object.keys(a.grade.checks).every(k => one(k, ["reference", "representation", "value"]) && one((a.grade as { checks: Record<string, unknown> }).checks[k], ["correct", "incorrect"])) && text(a.grade.feedback) && one(a.helpLevel, ["I", "P", "E", "unknown"]) && date(a.createdAt), 50)) return false;
  return list(v.deliveries, validDelivery, 23) && exact(v.capabilities, ["canSaveDraft", "canSubmit", "canRequestHelp", "canClose"]) && Object.values(v.capabilities).every(b => typeof b === "boolean");
}
function task(v: unknown): v is ReviewedTask {
  if (!obj(v) || !text(v.id, 80) || !text(v.title, 2000) || !text(v.prompt, 2000) || !fraction(v.wholePortion) || !fraction(v.partPortion)) return false;
  if (Object.hasOwn(v, "mathOperation") && v.mathOperation !== "divide") return false;
  const base = ["id", "title", "prompt", "wholePortion", "partPortion", "kind", ...(Object.hasOwn(v, "mathOperation") ? ["mathOperation"] : [])];
  if (v.kind === "reference_choice") return keys(v, [...base, "options"]) && Array.isArray(v.options) && v.options.length === 3 && v.options.every(o => exact(o, ["id", "label"]) && one(o.id, ["whole", "base", "outside"]) && text(o.label)) && new Set(v.options.map(o => o.id)).size === 3;
  if (v.kind === "formula_fraction") return keys(v, [...base, "operations"]) && JSON.stringify(v.operations) === '["add","multiply","divide"]';
  const d = v.diagram;
  if (v.kind !== "area_fraction" || !keys(v, [...base, "diagram"]) || !exact(d, ["rows", "columns", "indexing", "baseCells", "figures"]) || !integer(d.rows, 1, 9) || !integer(d.columns, 1, 9) || d.indexing !== "row_major") return false;
  const cells = (a: unknown) => Array.isArray(a) && a.length > 0 && a.length <= Number(d.rows) * Number(d.columns) && a.every(c => integer(c, 0, Number(d.rows) * Number(d.columns) - 1)) && new Set(a).size === a.length;
  return cells(d.baseCells) && Array.isArray(d.figures) && d.figures.length === 3 && d.figures.every(f => exact(f, ["id", "label", "selectedCells"]) && one(f.id, ["A", "B", "C"]) && text(f.label) && cells(f.selectedCells)) && new Set(d.figures.map(f => f.id)).size === 3;
}
export function parseReviewedSession(v: unknown, expectedId?: string): ReviewedSession {
  if (!exact(v, ["runtime", "id", "courseId", "courseVersion", "title", "source", "learnerId", "learnerCardVersion", "version", "status", "stepIndex", "stepCount", "adaptation", "presentation", "currentStep", "draft", "attempts", "deliveries", "progress", "capabilities", "createdAt", "updatedAt", "completedAt", ...(obj(v) && Object.hasOwn(v, "practice") ? ["practice"] : [])]) || v.runtime !== REVIEWED_RUNTIME || !isClassroomId(v.id) || expectedId && v.id !== expectedId || !text(v.courseId, 80) || !integer(v.courseVersion, 1) || !text(v.title) || !isClassroomId(v.learnerId) || !(v.learnerCardVersion === null || integer(v.learnerCardVersion, 1)) || !integer(v.version, 1) || !one(v.status, ["active", "paused", "completed"]) || !integer(v.stepIndex, 0, 6) || v.stepCount !== 6 || (v.status === "completed") !== (v.stepIndex === 6) || !date(v.createdAt) || !date(v.updatedAt) || !(v.completedAt === null || date(v.completedAt))) return invalid();
  const source = v.source, a = v.adaptation, p = v.presentation;
  if (!exact(source, ["kind", "courseId", "releaseId", "version", "contentSha256"]) || source.kind !== "reviewed_market_course" || source.courseId !== v.courseId || source.version !== v.courseVersion || !text(source.releaseId, 80) || typeof source.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.contentSha256) || !exact(a, ["path", "reason", "selectedAfterDiagnosis"]) || !one(a.path, ["standard", "supplement"]) || !text(a.reason, 100) || typeof a.selectedAfterDiagnosis !== "boolean" || !exact(p, ["density", "readingSupport"]) || !one(p.density, ["compact", "one_action"]) || !one(p.readingSupport, [null, "self_read", "adult_read"])) return invalid();
  const step = v.currentStep, name = reviewedSteps[v.stepIndex];
  if (name) {
    const extra = name === "opening" ? "objectives" : name === "teaching" ? "teaching" : name === "report" ? "notice" : "task";
    if (!exact(step, ["id", "name", "phase", "title", extra]) || step.id !== `${v.courseId}:${name}` || step.name !== name || step.phase !== (extra === "task" ? "tasks" : name) || !text(step.title)) return invalid();
    if (extra === "objectives" && (!list(step.objectives, t => text(t), 12) || !(step.objectives as unknown[]).length)) return invalid();
    if (extra === "notice" && !text(step.notice)) return invalid();
    if (extra === "task" && (!task(step.task) || step.task.id !== name)) return invalid();
    if (extra === "teaching" && (!exact(step.teaching, ["example", "text"]) || !obj(step.teaching.example) || !keys(step.teaching.example, ["wholePortion", "partPortion", ...(Object.hasOwn(step.teaching.example, "mathOperation") ? ["mathOperation"] : [])]) || Object.hasOwn(step.teaching.example, "mathOperation") && step.teaching.example.mathOperation !== "divide" || !fraction(step.teaching.example.wholePortion) || !fraction(step.teaching.example.partPortion) || !list(step.teaching.text, t => text(t), 24) || !(step.teaching.text as unknown[]).length)) return invalid();
  } else if (step !== null) return invalid();
  if (!exact(v.draft, ["revision", "answer"]) || !integer(v.draft.revision) || !(v.draft.answer === null || validReviewedDraft(v.draft.answer)) || obj(step) && obj(step.task) && v.draft.answer !== null && (v.draft.answer as ReviewedDraft).kind !== step.task.kind) return invalid();
  if (!list(v.attempts, item => exact(item, ["id", "stepId", "number", "first", "answer", "grade", "helpLevel", "createdAt"]) && isClassroomId(item.id) && item.stepId === (obj(step) ? step.id : `${v.courseId}:report`) && integer(item.number, 1, 50) && item.first === (item.number === 1) && validReviewedDraft(item.answer) && exact(item.grade, ["status", "checks", "feedback"]) && one(item.grade.status, ["correct", "incorrect"]) && obj(item.grade.checks) && Object.keys(item.grade.checks).every(k => one(k, ["reference", "representation", "value"]) && one((item.grade as { checks: Record<string, unknown> }).checks[k], ["correct", "incorrect"])) && text(item.grade.feedback) && one(item.helpLevel, ["I", "P", "E", "unknown"]) && date(item.createdAt), 50)) return invalid();
  if (!list(v.deliveries, d => exact(d, ["id", "helpId", "ordinal", "level", "text", "status", "source", "createdAt", "acknowledgedAt"]) && isClassroomId(d.id) && text(d.helpId, 120) && one(d.source, ["reviewed_course", "model"]) && (d.source === "model" ? d.ordinal === null : integer(d.ordinal, 1, 3)) && one(d.level, ["P", "E"]) && text(d.text) && one(d.status, ["issued", "acknowledged"]) && date(d.createdAt) && (d.status === "issued" ? d.acknowledgedAt === null : date(d.acknowledgedAt)), 23)) return invalid();
  if (!exact(v.progress, ["attemptedTasks", "totalTasks", "submissionCount", "acknowledgedHints"]) || !Object.values(v.progress).every(n => integer(n, 0, 1000)) || v.progress.totalTasks !== 3 || !exact(v.capabilities, ["canSaveDraft", "canSubmit", "canNext", "canRequestHelp", "canPause", "canResume", "canFinish"]) || !Object.values(v.capabilities).every(b => typeof b === "boolean")) return invalid();
  if (Object.hasOwn(v, "practice") && v.practice !== null && (!obj(step) || !validReviewedPractice(v.practice, step.id))) return invalid();
  return structuredClone(v) as unknown as ReviewedSession;
}
export function validReviewedAction(v: unknown): v is ReviewedAction {
  if (!obj(v) || !isClassroomId(v.clientRequestId) || !integer(v.expectedVersion, 1) || !text(v.stepId, 120)) return false;
  const base = ["clientRequestId", "expectedVersion", "stepId", "action"];
  if (v.action === "select_practice") return keys(v, [...base, "direction", "practiceId", "draftRevision"]) && one(v.direction, ["harder", "easier", "original"]) &&
    (v.practiceId === null ? v.draftRevision === null : isClassroomId(v.practiceId) && integer(v.draftRevision));
  const practice = typeof v.action === "string" && v.action.startsWith("practice_");
  const name = practice ? (v.action as string).slice(9) : v.action;
  const scope = practice ? ["practiceId", "draftRevision"] : [];
  if (practice && (!isClassroomId(v.practiceId) || !integer(v.draftRevision))) return false;
  if (name === "save_draft" || name === "submit") return keys(v, [...base, ...(practice ? ["practiceId"] : []), "draftRevision", "answer", ...(Object.hasOwn(v, "adultHelp") ? ["adultHelp"] : [])]) && integer(v.draftRevision) && (name === "save_draft" && v.answer === null || (practice ? validPracticeDraft(v.answer) : validReviewedDraft(v.answer))) && (name === "save_draft" ? !Object.hasOwn(v, "adultHelp") : !Object.hasOwn(v, "adultHelp") || one(v.adultHelp, ["none", "access_only", "math_hint", "answer", "unknown"]));
  if (name === "ack_help") return keys(v, [...base, ...scope, "deliveryId"]) && isClassroomId(v.deliveryId);
  return keys(v, [...base, ...scope]) && one(name, practice ? ["request_help"] : ["next", "request_help", "pause", "resume", "finish"]);
}
export function parseReviewedResult(v: unknown, id?: string, input?: ReviewedAction): ReviewedResult {
  if (!obj(v) || !keys(v, ["session", "receipt", ...(Object.hasOwn(v, "replayed") ? ["replayed"] : []), ...(Object.hasOwn(v, "changed") ? ["changed"] : []), ...(Object.hasOwn(v, "reason") ? ["reason"] : [])]) || Object.hasOwn(v, "replayed") && typeof v.replayed !== "boolean") return invalid();
  if (Object.hasOwn(v, "changed") && typeof v.changed !== "boolean" || Object.hasOwn(v, "reason") && !text(v.reason, 2000)) return invalid();
  const session = parseReviewedSession(v.session, id), r = v.receipt;
  if (!exact(r, ["clientRequestId", "action", "sessionVersion", "appliedAt"]) || !isClassroomId(r.clientRequestId) || !one(r.action, ["start", "save_draft", "submit", "ack_help", "next", "request_help", "pause", "resume", "finish", "select_practice", "practice_save_draft", "practice_submit", "practice_request_help", "practice_ack_help"]) || !integer(r.sessionVersion, 1, session.version) || !date(r.appliedAt) || input && (r.clientRequestId !== input.clientRequestId || r.action !== input.action || (r.action === "select_practice" ? r.sessionVersion < input.expectedVersion : r.sessionVersion <= input.expectedVersion))) return invalid();
  return { ...v, session } as ReviewedResult;
}
export function createReviewedClassroomApi(request: <T>(path: string, options?: RequestOptions) => Promise<T>) {
  const sid = (id: string) => { if (!isClassroomId(id)) throw new AuthApiError("invalid_request", "课堂标识无效。"); return id.toLowerCase(); };
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const r = await request<unknown>("/v1/study/classroom-sessions" + path, options); throwIfAborted(options.signal); return r; }
  return {
    async load(id: string, signal?: AbortSignal) { const r = await call(`/${sid(id)}`, { signal }); if (!exact(r, ["session"])) return invalid(); return parseReviewedSession(r.session, id); },
    async act(id: string, input: ReviewedAction, signal?: AbortSignal) { if (!validReviewedAction(input)) throw new AuthApiError("invalid_request", "课堂操作无效。"); const { action, ...selection } = input; return parseReviewedResult(await call(`/${sid(id)}/${action === "select_practice" ? "native-practice" : "actions"}`, { method: "POST", body: action === "select_practice" ? selection : input, signal }), id, input); },
    async receipt(id: string, input: ReviewedAction, signal?: AbortSignal) { return parseReviewedResult(await call(`/${sid(id)}/actions/${sid(input.clientRequestId)}`, { signal }), id, input); },
  };
}
export function emptyReviewedDraft(task: ReviewedTask): ReviewedDraft {
  return task.kind === "reference_choice" ? { kind: task.kind, choiceId: null } : task.kind === "area_fraction" ? { kind: task.kind, figureId: null, numerator: "", denominator: "" } : { kind: task.kind, operation: null, numerator: "", denominator: "" };
}
