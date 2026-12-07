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
export type ReviewedTask = { id: string; title: string; prompt: string; wholePortion: Fraction; partPortion: Fraction } & (
  { kind: "reference_choice"; options: { id: "whole" | "base" | "outside"; label: string }[] }
  | { kind: "area_fraction"; diagram: Diagram }
  | { kind: "formula_fraction"; operations: ("add" | "multiply" | "divide")[] });
export type ReviewedStep = { id: string; name: StepName; phase: string; title: string; task?: ReviewedTask; objectives?: string[]; teaching?: { example: { wholePortion: Fraction; partPortion: Fraction }; text: string[] }; notice?: string };
export type ReviewedDelivery = { id: string; helpId: string; ordinal: number | null; level: "P" | "E"; text: string; status: "issued" | "acknowledged"; source: "reviewed_course" | "model"; createdAt: string; acknowledgedAt: string | null };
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
};
export type AdultHelp = "none" | "access_only" | "math_hint" | "answer" | "unknown";
export type ReviewedAction = { clientRequestId: string; expectedVersion: number; stepId: string } & (
  { action: "save_draft"; draftRevision: number; answer: ReviewedDraft | null }
  | { action: "submit"; draftRevision: number; answer: ReviewedDraft; adultHelp?: AdultHelp }
  | { action: "ack_help"; deliveryId: string }
  | { action: "next" | "request_help" | "pause" | "resume" | "finish" });
export type ReviewedResult = { session: ReviewedSession; receipt: { clientRequestId: string; action: ReviewedAction["action"] | "start"; sessionVersion: number; appliedAt: string }; replayed?: boolean };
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
function task(v: unknown): v is ReviewedTask {
  if (!obj(v) || !text(v.id, 80) || !text(v.title, 2000) || !text(v.prompt, 2000) || !fraction(v.wholePortion) || !fraction(v.partPortion)) return false;
  const base = ["id", "title", "prompt", "wholePortion", "partPortion", "kind"];
  if (v.kind === "reference_choice") return keys(v, [...base, "options"]) && Array.isArray(v.options) && v.options.length === 3 && v.options.every(o => exact(o, ["id", "label"]) && one(o.id, ["whole", "base", "outside"]) && text(o.label)) && new Set(v.options.map(o => o.id)).size === 3;
  if (v.kind === "formula_fraction") return keys(v, [...base, "operations"]) && JSON.stringify(v.operations) === '["add","multiply","divide"]';
  const d = v.diagram;
  if (v.kind !== "area_fraction" || !keys(v, [...base, "diagram"]) || !exact(d, ["rows", "columns", "indexing", "baseCells", "figures"]) || !integer(d.rows, 1, 9) || !integer(d.columns, 1, 9) || d.indexing !== "row_major") return false;
  const cells = (a: unknown) => Array.isArray(a) && a.length > 0 && a.length <= Number(d.rows) * Number(d.columns) && a.every(c => integer(c, 0, Number(d.rows) * Number(d.columns) - 1)) && new Set(a).size === a.length;
  return cells(d.baseCells) && Array.isArray(d.figures) && d.figures.length === 3 && d.figures.every(f => exact(f, ["id", "label", "selectedCells"]) && one(f.id, ["A", "B", "C"]) && text(f.label) && cells(f.selectedCells)) && new Set(d.figures.map(f => f.id)).size === 3;
}
export function parseReviewedSession(v: unknown, expectedId?: string): ReviewedSession {
  if (!exact(v, ["runtime", "id", "courseId", "courseVersion", "title", "source", "learnerId", "learnerCardVersion", "version", "status", "stepIndex", "stepCount", "adaptation", "presentation", "currentStep", "draft", "attempts", "deliveries", "progress", "capabilities", "createdAt", "updatedAt", "completedAt"]) || v.runtime !== REVIEWED_RUNTIME || !isClassroomId(v.id) || expectedId && v.id !== expectedId || !text(v.courseId, 80) || !integer(v.courseVersion, 1) || !text(v.title) || !isClassroomId(v.learnerId) || !(v.learnerCardVersion === null || integer(v.learnerCardVersion, 1)) || !integer(v.version, 1) || !one(v.status, ["active", "paused", "completed"]) || !integer(v.stepIndex, 0, 6) || v.stepCount !== 6 || (v.status === "completed") !== (v.stepIndex === 6) || !date(v.createdAt) || !date(v.updatedAt) || !(v.completedAt === null || date(v.completedAt))) return invalid();
  const source = v.source, a = v.adaptation, p = v.presentation;
  if (!exact(source, ["kind", "courseId", "releaseId", "version", "contentSha256"]) || source.kind !== "reviewed_market_course" || source.courseId !== v.courseId || source.version !== v.courseVersion || !text(source.releaseId, 80) || typeof source.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.contentSha256) || !exact(a, ["path", "reason", "selectedAfterDiagnosis"]) || !one(a.path, ["standard", "supplement"]) || !text(a.reason, 100) || typeof a.selectedAfterDiagnosis !== "boolean" || !exact(p, ["density", "readingSupport"]) || !one(p.density, ["compact", "one_action"]) || !one(p.readingSupport, [null, "self_read", "adult_read"])) return invalid();
  const step = v.currentStep, name = reviewedSteps[v.stepIndex];
  if (name) {
    const extra = name === "opening" ? "objectives" : name === "teaching" ? "teaching" : name === "report" ? "notice" : "task";
    if (!exact(step, ["id", "name", "phase", "title", extra]) || step.id !== `${v.courseId}:${name}` || step.name !== name || step.phase !== (extra === "task" ? "tasks" : name) || !text(step.title)) return invalid();
    if (extra === "objectives" && (!list(step.objectives, t => text(t), 12) || !(step.objectives as unknown[]).length)) return invalid();
    if (extra === "notice" && !text(step.notice)) return invalid();
    if (extra === "task" && (!task(step.task) || step.task.id !== name)) return invalid();
    if (extra === "teaching" && (!exact(step.teaching, ["example", "text"]) || !exact(step.teaching.example, ["wholePortion", "partPortion"]) || !fraction(step.teaching.example.wholePortion) || !fraction(step.teaching.example.partPortion) || !list(step.teaching.text, t => text(t), 24) || !(step.teaching.text as unknown[]).length)) return invalid();
  } else if (step !== null) return invalid();
  if (!exact(v.draft, ["revision", "answer"]) || !integer(v.draft.revision) || !(v.draft.answer === null || validReviewedDraft(v.draft.answer)) || obj(step) && obj(step.task) && v.draft.answer !== null && (v.draft.answer as ReviewedDraft).kind !== step.task.kind) return invalid();
  if (!list(v.attempts, item => exact(item, ["id", "stepId", "number", "first", "answer", "grade", "helpLevel", "createdAt"]) && isClassroomId(item.id) && item.stepId === (obj(step) ? step.id : `${v.courseId}:report`) && integer(item.number, 1, 50) && item.first === (item.number === 1) && validReviewedDraft(item.answer) && exact(item.grade, ["status", "checks", "feedback"]) && one(item.grade.status, ["correct", "incorrect"]) && obj(item.grade.checks) && Object.keys(item.grade.checks).every(k => one(k, ["reference", "representation", "value"]) && one((item.grade as { checks: Record<string, unknown> }).checks[k], ["correct", "incorrect"])) && text(item.grade.feedback) && one(item.helpLevel, ["I", "P", "E", "unknown"]) && date(item.createdAt), 50)) return invalid();
  if (!list(v.deliveries, d => exact(d, ["id", "helpId", "ordinal", "level", "text", "status", "source", "createdAt", "acknowledgedAt"]) && isClassroomId(d.id) && text(d.helpId, 120) && one(d.source, ["reviewed_course", "model"]) && (d.source === "model" ? d.ordinal === null : integer(d.ordinal, 1, 3)) && one(d.level, ["P", "E"]) && text(d.text) && one(d.status, ["issued", "acknowledged"]) && date(d.createdAt) && (d.status === "issued" ? d.acknowledgedAt === null : date(d.acknowledgedAt)), 23)) return invalid();
  if (!exact(v.progress, ["attemptedTasks", "totalTasks", "submissionCount", "acknowledgedHints"]) || !Object.values(v.progress).every(n => integer(n, 0, 1000)) || v.progress.totalTasks !== 3 || !exact(v.capabilities, ["canSaveDraft", "canSubmit", "canNext", "canRequestHelp", "canPause", "canResume", "canFinish"]) || !Object.values(v.capabilities).every(b => typeof b === "boolean")) return invalid();
  return structuredClone(v) as unknown as ReviewedSession;
}
export function validReviewedAction(v: unknown): v is ReviewedAction {
  if (!obj(v) || !isClassroomId(v.clientRequestId) || !integer(v.expectedVersion, 1) || !text(v.stepId, 120)) return false;
  const base = ["clientRequestId", "expectedVersion", "stepId", "action"];
  if (v.action === "save_draft" || v.action === "submit") return keys(v, [...base, "draftRevision", "answer", ...(Object.hasOwn(v, "adultHelp") ? ["adultHelp"] : [])]) && integer(v.draftRevision) && (v.action === "save_draft" && v.answer === null || validReviewedDraft(v.answer)) && (v.action === "save_draft" ? !Object.hasOwn(v, "adultHelp") : !Object.hasOwn(v, "adultHelp") || one(v.adultHelp, ["none", "access_only", "math_hint", "answer", "unknown"]));
  if (v.action === "ack_help") return keys(v, [...base, "deliveryId"]) && isClassroomId(v.deliveryId);
  return keys(v, base) && one(v.action, ["next", "request_help", "pause", "resume", "finish"]);
}
export function parseReviewedResult(v: unknown, id?: string, input?: ReviewedAction): ReviewedResult {
  if (!obj(v) || !keys(v, ["session", "receipt", ...(Object.hasOwn(v, "replayed") ? ["replayed"] : [])]) || Object.hasOwn(v, "replayed") && typeof v.replayed !== "boolean") return invalid();
  const session = parseReviewedSession(v.session, id), r = v.receipt;
  if (!exact(r, ["clientRequestId", "action", "sessionVersion", "appliedAt"]) || !isClassroomId(r.clientRequestId) || !one(r.action, ["start", "save_draft", "submit", "ack_help", "next", "request_help", "pause", "resume", "finish"]) || !integer(r.sessionVersion, 1, session.version) || !date(r.appliedAt) || input && (r.clientRequestId !== input.clientRequestId || r.action !== input.action || r.sessionVersion <= input.expectedVersion)) return invalid();
  return { ...v, session } as ReviewedResult;
}
export function createReviewedClassroomApi(request: <T>(path: string, options?: RequestOptions) => Promise<T>) {
  const sid = (id: string) => { if (!isClassroomId(id)) throw new AuthApiError("invalid_request", "课堂标识无效。"); return id.toLowerCase(); };
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const r = await request<unknown>("/v1/study/classroom-sessions" + path, options); throwIfAborted(options.signal); return r; }
  return {
    async load(id: string, signal?: AbortSignal) { const r = await call(`/${sid(id)}`, { signal }); if (!exact(r, ["session"])) return invalid(); return parseReviewedSession(r.session, id); },
    async act(id: string, input: ReviewedAction, signal?: AbortSignal) { if (!validReviewedAction(input)) throw new AuthApiError("invalid_request", "课堂操作无效。"); return parseReviewedResult(await call(`/${sid(id)}/actions`, { method: "POST", body: input, signal }), id, input); },
    async receipt(id: string, input: ReviewedAction, signal?: AbortSignal) { return parseReviewedResult(await call(`/${sid(id)}/actions/${sid(input.clientRequestId)}`, { signal }), id, input); },
  };
}
export function emptyReviewedDraft(task: ReviewedTask): ReviewedDraft {
  return task.kind === "reference_choice" ? { kind: task.kind, choiceId: null } : task.kind === "area_fraction" ? { kind: task.kind, figureId: null, numerator: "", denominator: "" } : { kind: task.kind, operation: null, numerator: "", denominator: "" };
}
