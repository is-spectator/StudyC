import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";

export type MarketCourseId = "compare-quantities-v1" | "compose-five-v1" | "add-within-five-v1" | "solid-shapes-v1";
export type CourseAnswer = { kind: "choice"; choiceId: string } | { kind: "number"; value: number } | { kind: "allocation"; left: number; right: number } | { kind: "selection"; objectIds: string[] };
export type ClassroomUnansweredAnswer = Record<string, never>;
export type VisualObject = { id: string; kind: "rabbit" | "bear" | "apple" | "pear" | "counter" | "cube" | "cuboid" | "sphere" | "cylinder"; label: string; color: "blue" | "orange" | "green" | "purple" | "red"; size: "small" | "medium" | "large" };
export type CourseVisual = { kind: "animals" | "fruits" | "counters" | "shapes"; layout: "rows" | "groups" | "scene"; groups: { id: string; label: string; objects: VisualObject[] }[]; caption: string };
export type CourseInteraction = { kind: "choice"; prompt: string; options: { id: string; label: string }[] } | { kind: "number"; prompt: string; min: number; max: number } | { kind: "allocation"; prompt: string; total: number; leftLabel: string; rightLabel: string } | { kind: "selection"; prompt: string; selectableIds: string[] };
export type CoursePhase = "instruction" | "practice" | "check" | "finish";
export interface MarketCourse { id: MarketCourseId; version: 1; title: string; subtitle: string; subject: "math"; level: "小学起步"; estimatedMinutes: number; topics: string[]; maturity: "reviewed_sample"; maturityLabel: "审核样板·试用"; coverKind: CourseVisual["kind"] }
export interface MarketCourseDetail extends MarketCourse { objectives: string[]; prerequisites: string[]; selfLearningBoundary: string; stepPreviews: { id: string; title: string; phase: CoursePhase }[] }
export interface ClassroomStep { id: string; title: string; phase: CoursePhase; text: string[]; visual: CourseVisual | null; interaction: CourseInteraction | null; presentation: { density: "one_action" | "compact"; expression: "point_or_number" }; notice: string }
export type ClassroomActionName = "submit" | "next" | "skip" | "pause" | "resume" | "request_help" | "ack_help" | "ask" | "not_understood" | "too_easy" | "interest";
export interface ClassroomReceipt { clientRequestId: string; action: "start" | ClassroomActionName; sessionVersion: number; appliedAt: string }
export interface ClassroomAttempt { id: string; stepId: string; number: number; first: boolean; answer: CourseAnswer | ClassroomUnansweredAnswer; grade: { status: "correct" | "incorrect" | "unanswered" | "invalid"; checks: { response: "correct" | "incorrect" | "unobserved" | "invalid" }; feedback: string; misconception: string | null; remediationId: string | null; advanceAllowed: boolean }; helpLevel: "I" | "P" | "E" | "unknown"; createdAt: string }
export interface ClassroomSummary { id: string; courseId: string; courseVersion: number; title: string; learnerId: string | null; learnerCardVersion: number | null; version: number; status: "active" | "paused" | "completed"; stepIndex: number; stepCount: number; preferences: { presentationPreference: "show_first" | "try_first"; density: "one_action" | "compact"; source: "default" | "learner_card" | "session" }; progress: { submittedSteps: number; skippedSteps: number }; feedback: [string, string, string]; createdAt: string; updatedAt: string; completedAt: string | null }
export interface ClassroomSession extends ClassroomSummary { currentStep: ClassroomStep | null; draft: CourseAnswer | null; attempts: ClassroomAttempt[]; delivery: { id: string; helpId: string; level: "P" | "E"; text: string; status: "issued" | "acknowledged"; source: "reviewed_course" | "model"; createdAt: string } | null; messages: { id: string; role: "user" | "assistant"; text: string; source: "user" | "reviewed_course" | "model"; createdAt: string }[]; capabilities: { canSubmit: boolean; canNext: boolean; canSkip: boolean; canPause: boolean; canResume: boolean; canRequestHelp: boolean }; lastOperation: ClassroomReceipt | null }
export interface ClassroomStart { clientRequestId: string; courseId: MarketCourseId; presentationPreference?: "show_first" | "try_first" }
type ActionBase = { clientRequestId: string; expectedVersion: number; stepId: string };
export type ClassroomAdultHelp = "none"|"access_only"|"math_hint"|"answer"|"unknown";
export type ClassroomAction = ActionBase & ({ action: "submit"; answer: CourseAnswer; adultHelp?:ClassroomAdultHelp } | { action: "pause"; draft: CourseAnswer | null; adultHelp?:ClassroomAdultHelp } | { action: "ask"; text: string } | { action: "ack_help"; deliveryId: string } | { action: Exclude<ClassroomActionName, "submit" | "pause" | "ask" | "ack_help"> });
export interface ClassroomResult { session: ClassroomSession; receipt: ClassroomReceipt; replayed: boolean }
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
export const marketCourseIds: readonly MarketCourseId[] = ["compare-quantities-v1", "compose-five-v1", "add-within-five-v1", "solid-shapes-v1"];
export const isMarketCourseId = (v: unknown): v is MarketCourseId => marketCourseIds.includes(v as MarketCourseId);
export const isClassroomId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const emptyAnswer = (v: unknown): v is ClassroomUnansweredAnswer => obj(v) && Object.keys(v).length === 0;
const keys = (v: Record<string, unknown>, list: string[]) => Object.keys(v).length === list.length && list.every(k => Object.hasOwn(v, k));
const str = (v: unknown): v is string => typeof v === "string" && v.length <= 12000;
const textId = (v: unknown): v is string => str(v) && v.length > 0 && v.length <= 120;
const num = (v: unknown, min = 0, max = 2147483646): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const arr = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 100 && v.every(str);
const date = (v: unknown): v is string => str(v) && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
const one = (v: unknown, values: string[]) => typeof v === "string" && values.includes(v);
const phase = (v: unknown) => one(v, ["instruction", "practice", "check", "finish"]);
function invalid(): never { throw new AuthApiError("invalid_response", "课程回复不完整，请重新读取；你的作答草稿会保留。"); }
function bad(): never { throw new AuthApiError("invalid_request", "课程请求无效，请核对后重试。"); }
export function validCourseAnswer(v: unknown): v is CourseAnswer {
  if (!obj(v)) return false;
  if (v.kind === "choice") return keys(v, ["kind", "choiceId"]) && textId(v.choiceId);
  if (v.kind === "number") return keys(v, ["kind", "value"]) && num(v.value, 0, 100);
  if (v.kind === "allocation") return keys(v, ["kind", "left", "right"]) && num(v.left, 0, 100) && num(v.right, 0, 100);
  return v.kind === "selection" && keys(v, ["kind", "objectIds"]) && Array.isArray(v.objectIds) && v.objectIds.length <= 30 && v.objectIds.every(textId) && new Set(v.objectIds).size === v.objectIds.length;
}
export function parseCourseVisual(v: unknown): CourseVisual {
  if (!obj(v) || !keys(v, ["kind", "layout", "groups", "caption"]) || !one(v.kind, ["animals", "fruits", "counters", "shapes"]) || !one(v.layout, ["rows", "groups", "scene"]) || !str(v.caption) || !Array.isArray(v.groups) || v.groups.length > 10) return invalid();
  const ids: string[] = [];
  for (const g of v.groups) {
    if (!obj(g) || !keys(g, ["id", "label", "objects"]) || !textId(g.id) || !str(g.label) || !Array.isArray(g.objects) || g.objects.length > 30) return invalid();
    for (const o of g.objects) {
      if (!obj(o) || !keys(o, ["id", "kind", "label", "color", "size"]) || !textId(o.id) || !str(o.label) || !one(o.kind, ["rabbit", "bear", "apple", "pear", "counter", "cube", "cuboid", "sphere", "cylinder"]) || !one(o.color, ["blue", "orange", "green", "purple", "red"]) || !one(o.size, ["small", "medium", "large"])) return invalid();
      ids.push(o.id);
    }
  }
  if (new Set(ids).size !== ids.length) return invalid();
  return structuredClone(v) as CourseVisual;
}
function parseInteraction(v: unknown): CourseInteraction {
  if (!obj(v) || !str(v.prompt)) return invalid();
  if (v.kind === "choice" && keys(v, ["kind", "prompt", "options"]) && Array.isArray(v.options) && v.options.length > 0 && v.options.length <= 12 && v.options.every(o => obj(o) && keys(o, ["id", "label"]) && textId(o.id) && str(o.label)) && new Set(v.options.map(o => o.id)).size === v.options.length) return structuredClone(v) as CourseInteraction;
  if (v.kind === "number" && keys(v, ["kind", "prompt", "min", "max"]) && num(v.min, 0, 100) && num(v.max, v.min, 100)) return structuredClone(v) as CourseInteraction;
  if (v.kind === "allocation" && keys(v, ["kind", "prompt", "total", "leftLabel", "rightLabel"]) && num(v.total, 0, 30) && str(v.leftLabel) && str(v.rightLabel)) return structuredClone(v) as CourseInteraction;
  if (v.kind === "selection" && keys(v, ["kind", "prompt", "selectableIds"]) && Array.isArray(v.selectableIds) && v.selectableIds.length <= 30 && v.selectableIds.every(textId) && new Set(v.selectableIds).size === v.selectableIds.length) return structuredClone(v) as CourseInteraction;
  return invalid();
}
const summaryKeys = ["id", "version", "title", "subtitle", "subject", "level", "estimatedMinutes", "topics", "maturity", "maturityLabel", "coverKind"];
export function parseMarketCourse(v: unknown, detail = false): MarketCourseDetail | MarketCourse {
  if (!obj(v) || !keys(v, detail ? [...summaryKeys, "objectives", "prerequisites", "selfLearningBoundary", "stepPreviews"] : summaryKeys) || !isMarketCourseId(v.id) || v.version !== 1 || !str(v.title) || !str(v.subtitle) || v.subject !== "math" || v.level !== "小学起步" || !num(v.estimatedMinutes, 1, 120) || !arr(v.topics) || v.maturity !== "reviewed_sample" || v.maturityLabel !== "审核样板·试用" || !one(v.coverKind, ["animals", "fruits", "counters", "shapes"])) return invalid();
  if (detail && (!arr(v.objectives) || !arr(v.prerequisites) || !str(v.selfLearningBoundary) || !Array.isArray(v.stepPreviews) || !v.stepPreviews.every(s => obj(s) && keys(s, ["id", "title", "phase"]) && textId(s.id) && s.id.startsWith(`${v.id}:`) && str(s.title) && phase(s.phase)))) return invalid();
  return structuredClone(v) as unknown as MarketCourseDetail | MarketCourse;
}
export function parseClassroomStep(v: unknown, courseId: MarketCourseId): ClassroomStep {
  if (!obj(v) || !keys(v, ["id", "title", "phase", "text", "visual", "interaction", "presentation", "notice"]) || !textId(v.id) || !v.id.startsWith(`${courseId}:`) || !str(v.title) || !phase(v.phase) || !arr(v.text) || !str(v.notice) || !obj(v.presentation) || !keys(v.presentation, ["density", "expression"]) || !one(v.presentation.density, ["one_action", "compact"]) || v.presentation.expression !== "point_or_number") return invalid();
  const visual = v.visual === null ? null : parseCourseVisual(v.visual), interaction = v.interaction === null ? null : parseInteraction(v.interaction);
  if (interaction?.kind === "selection" && (!visual || interaction.selectableIds.some(id => !visual.groups.some(g => g.objects.some(o => o.id === id))))) return invalid();
  return { ...structuredClone(v), visual, interaction } as unknown as ClassroomStep;
}
const sessionSummaryKeys = ["id", "courseId", "courseVersion", "title", "learnerId", "learnerCardVersion", "version", "status", "stepIndex", "stepCount", "preferences", "progress", "feedback", "createdAt", "updatedAt", "completedAt"];
export function parseClassroomSummary(v: unknown): ClassroomSummary {
  if (!obj(v) || !keys(v, sessionSummaryKeys) || !isClassroomId(v.id) || !(isMarketCourseId(v.courseId)||typeof v.courseId==='string'&&v.courseId.startsWith('material-')&&isClassroomId(v.courseId.slice(9))) || v.courseVersion !== 1 || !str(v.title) || !(v.learnerId === null || isClassroomId(v.learnerId)) || !(v.learnerCardVersion === null || num(v.learnerCardVersion, 1)) || !num(v.version, 1) || !one(v.status, ["active", "paused", "completed"]) || !num(v.stepCount, 1, 30) || !num(v.stepIndex, 0, v.stepCount) || !obj(v.preferences) || !keys(v.preferences, ["presentationPreference", "density", "source"]) || !one(v.preferences.presentationPreference, ["show_first", "try_first"]) || !one(v.preferences.density, ["one_action", "compact"]) || !one(v.preferences.source, ["default", "learner_card", "session"]) || !obj(v.progress) || !keys(v.progress, ["submittedSteps", "skippedSteps"]) || !num(v.progress.submittedSteps, 0, v.stepCount) || !num(v.progress.skippedSteps, 0, v.stepCount) || !arr(v.feedback) || v.feedback.length !== 3 || !date(v.createdAt) || !date(v.updatedAt) || !(v.completedAt === null || date(v.completedAt)) || (v.status === "completed") !== (v.stepIndex === v.stepCount) || (v.status === "completed") !== (v.completedAt !== null)) return invalid();
  // A child can start before a parent profile exists. A profile version,
  // however, can never be attributed without a stable child identity.
  if (v.learnerCardVersion !== null && v.learnerId === null) return invalid();
  return structuredClone(v) as unknown as ClassroomSummary;
}
const actions: ClassroomActionName[] = ["submit", "next", "skip", "pause", "resume", "request_help", "ack_help", "ask", "not_understood", "too_easy", "interest"];
export function parseClassroomReceipt(v: unknown): ClassroomReceipt {
  if (!obj(v) || !keys(v, ["clientRequestId", "action", "sessionVersion", "appliedAt"]) || !isClassroomId(v.clientRequestId) || !one(v.action, ["start", ...actions]) || !num(v.sessionVersion, 1) || !date(v.appliedAt)) return invalid();
  return structuredClone(v) as unknown as ClassroomReceipt;
}
export function parseClassroomSession(v: unknown, expectedId?: string): ClassroomSession {
  if (!obj(v) || !keys(v, [...sessionSummaryKeys, "currentStep", "draft", "attempts", "delivery", "messages", "capabilities", "lastOperation"])) return invalid();
  const summary = parseClassroomSummary(Object.fromEntries(sessionSummaryKeys.map(k => [k, v[k]])));
  if (expectedId && summary.id !== expectedId || !(v.draft === null || validCourseAnswer(v.draft) || emptyAnswer(v.draft)) || !Array.isArray(v.attempts) || v.attempts.length > 50 || !Array.isArray(v.messages) || v.messages.length > 300) return invalid();
  const stepCourseId = isMarketCourseId(summary.courseId) ? summary.courseId : obj(v.currentStep) && typeof v.currentStep.id === "string" ? v.currentStep.id.split(":")[0] : null;
  if (v.currentStep !== null && !isMarketCourseId(stepCourseId)) return invalid();
  const currentStep = v.currentStep === null ? null : parseClassroomStep(v.currentStep, stepCourseId as MarketCourseId);
  if ((summary.status === "completed") !== (currentStep === null)) return invalid();
  for (const a of v.attempts) {
    if (!obj(a) || !keys(a, ["id", "stepId", "number", "first", "answer", "grade", "helpLevel", "createdAt"]) || !isClassroomId(a.id) || a.stepId !== currentStep?.id || !num(a.number, 1, 50) || a.first !== (a.number === 1) || !(validCourseAnswer(a.answer) || emptyAnswer(a.answer)) || !one(a.helpLevel, ["I", "P", "E", "unknown"]) || !date(a.createdAt) || !obj(a.grade) || !keys(a.grade, ["status", "checks", "feedback", "misconception", "remediationId", "advanceAllowed"]) || !one(a.grade.status, ["correct", "incorrect", "unanswered", "invalid"]) || !obj(a.grade.checks) || !keys(a.grade.checks, ["response"]) || !one(a.grade.checks.response, ["correct", "incorrect", "unobserved", "invalid"]) || !str(a.grade.feedback) || !(a.grade.misconception === null || one(a.grade.misconception, ["quantity_comparison", "part_whole", "addition", "shape_identification"])) || !(a.grade.remediationId === null || textId(a.grade.remediationId)) || typeof a.grade.advanceAllowed !== "boolean") return invalid();
    if (emptyAnswer(a.answer) && (a.grade.status !== "unanswered" || a.grade.checks.response !== "unobserved")) return invalid();
  }
  for (const m of v.messages) if (!obj(m) || !keys(m, ["id", "role", "text", "source", "createdAt"]) || !isClassroomId(m.id) || !one(m.role, ["user", "assistant"]) || !str(m.text) || !(m.role === "user" ? m.source === "user" : one(m.source, ["reviewed_course", "model"])) || !date(m.createdAt)) return invalid();
  const d = v.delivery;
  if (d !== null && (!obj(d) || !keys(d, ["id", "helpId", "level", "text", "status", "source", "createdAt"]) || !isClassroomId(d.id) || !textId(d.helpId) || !one(d.level, ["P", "E"]) || !str(d.text) || !one(d.status, ["issued", "acknowledged"]) || !one(d.source, ["reviewed_course", "model"]) || !date(d.createdAt))) return invalid();
  if (!obj(v.capabilities) || !keys(v.capabilities, ["canSubmit", "canNext", "canSkip", "canPause", "canResume", "canRequestHelp"]) || !Object.values(v.capabilities).every(x => typeof x === "boolean")) return invalid();
  const lastOperation = v.lastOperation === null ? null : parseClassroomReceipt(v.lastOperation);
  if (lastOperation && lastOperation.sessionVersion > summary.version) return invalid();
  return { ...structuredClone(v), ...summary, draft: emptyAnswer(v.draft) ? null : structuredClone(v.draft), currentStep, lastOperation } as unknown as ClassroomSession;
}
export function validClassroomStart(v: unknown): v is ClassroomStart { return obj(v) && Object.keys(v).every(k => ["clientRequestId", "courseId", "presentationPreference"].includes(k)) && isClassroomId(v.clientRequestId) && isMarketCourseId(v.courseId) && (v.presentationPreference === undefined || one(v.presentationPreference, ["show_first", "try_first"])); }
export function validClassroomAction(v: unknown): v is ClassroomAction {
  if (!obj(v) || !isClassroomId(v.clientRequestId) || !num(v.expectedVersion, 1) || !textId(v.stepId) || !one(v.action, actions)) return false;
  const base = ["clientRequestId", "expectedVersion", "stepId", "action"];
  const helpKeys=v.adultHelp===undefined?[]:["adultHelp"];if(v.adultHelp!==undefined&&!one(v.adultHelp,["none","access_only","math_hint","answer","unknown"]))return false;
  if (v.action === "submit") return keys(v, [...base, "answer",...helpKeys]) && validCourseAnswer(v.answer);
  if (v.action === "pause") return keys(v, [...base, "draft",...helpKeys]) && (v.draft === null || validCourseAnswer(v.draft));
  if (v.action === "ack_help") return keys(v, [...base, "deliveryId"]) && isClassroomId(v.deliveryId);
  if (v.action === "ask") return keys(v, [...base, "text"]) && str(v.text) && v.text.length <= 1000 && v.text.trim().length > 0 && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v.text);
  return keys(v, base);
}
export function parseClassroomResult(v: unknown, expectedId?: string, input?: ClassroomStart | ClassroomAction, receiptOnly = false): ClassroomResult {
    if (!obj(v) || !keys(v, receiptOnly ? ["session", "receipt"] : ["session", "receipt", "replayed"]) || (!receiptOnly && typeof v.replayed !== "boolean")) return invalid();
    const session = parseClassroomSession(v.session, expectedId), receipt = parseClassroomReceipt(v.receipt);
    if (receipt.sessionVersion > session.version || input && (receipt.clientRequestId !== input.clientRequestId || receipt.action !== ("courseId" in input ? "start" : input.action) || "courseId" in input && session.courseId !== input.courseId)) return invalid();
    return { session, receipt, replayed: receiptOnly || v.replayed as boolean };
}
export function createCourseMarketApi(request: Request) {
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const v = await request<unknown>(`/v1/study${path}`, options); throwIfAborted(options.signal); return v; }
  const sid = (v: string) => isClassroomId(v) ? v.toLowerCase() : bad();
  return {
    async list(signal?: AbortSignal) { const v = await call("/course-market", { signal }); if (!obj(v) || !keys(v, ["items"]) || !Array.isArray(v.items) || v.items.length > 30) return invalid(); return v.items.map(x => parseMarketCourse(x) as MarketCourse); },
    async detail(courseId: string, signal?: AbortSignal) { if (!isMarketCourseId(courseId)) return bad(); const v = await call(`/course-market/${courseId}`, { signal }); if (!obj(v) || !keys(v, ["course"])) return invalid(); const course = parseMarketCourse(v.course, true) as MarketCourseDetail; if (course.id !== courseId) return invalid(); return course; },
    async sessions(signal?: AbortSignal) { const v = await call("/classroom-sessions", { signal }); if (!obj(v) || !keys(v, ["items"]) || !Array.isArray(v.items) || v.items.length > 100) return invalid(); return v.items.map(parseClassroomSummary); },
    async load(sessionId: string, signal?: AbortSignal) { const id = sid(sessionId), v = await call(`/classroom-sessions/${id}`, { signal }); if (!obj(v) || !keys(v, ["session"])) return invalid(); return parseClassroomSession(v.session, id); },
    async start(input: ClassroomStart, signal?: AbortSignal) { if (!validClassroomStart(input)) return bad(); return parseClassroomResult(await call("/classroom-sessions", { method: "POST", body: structuredClone(input), signal }), undefined, input); },
    async act(sessionId: string, input: ClassroomAction, signal?: AbortSignal) { if (!validClassroomAction(input)) return bad(); const id = sid(sessionId); return parseClassroomResult(await call(`/classroom-sessions/${id}/actions`, { method: "POST", body: structuredClone(input), signal }), id, input); },
    async receipt(sessionId: string, input: ClassroomAction, signal?: AbortSignal) { if (!validClassroomAction(input)) return bad(); const id = sid(sessionId); return parseClassroomResult(await call(`/classroom-sessions/${id}/actions/${sid(input.clientRequestId)}`, { signal }), id, input, true); },
  };
}
