import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { isCourseId } from "./reviewed-course-api.ts";
import { parseSegmentGraph, type SegmentGraph } from "./segment-graph.ts";
import { validLearnerText } from "./learner-api.ts";
import { parseAdaptivePresentation, type AdaptivePresentation } from "./adaptive-plan.ts";
import { validChildLessonChoice, type AdultAvailability, type ChildLessonChoice } from "./preparation-settings.ts";

export type AdultHelp = "none" | "access_only" | "math_hint" | "answer" | "unknown";
export type LessonDraft = {
  pairs: { from: string; to: string }[];
  pairEvents: { kind: "add" | "remove"; from: string; to: string }[];
  total: number | null; text: string; endpointIds: string[]; betweenIds: string[];
  choice: "same" | "different" | null;
  groupCounts: { startId: string; count: number | null }[];
  adultHelp: AdultHelp;
};
export type LessonActionName = "submit" | "next" | "skip" | "pause" | "resume" | "request_help" | "ack_help" | "clarify_concept";
type ActionBase = { clientRequestId: string; expectedVersion: number; stepId: string };
export type LessonAction = ActionBase & (
  { action: "submit"; answer: LessonDraft } | { action: "pause" | "skip"; draft: LessonDraft | null } |
  { action: "next" | "request_help" } | { action: "resume"; adultAvailability?: AdultAvailability } | { action: "ack_help"; deliveryId: string } |
  { action: "clarify_concept"; answer: "yes" | "no" | "unsure"; adultHelp: AdultHelp }
);
export type LessonReceipt = { clientRequestId: string; action: "start" | LessonActionName; sessionVersion: number; appliedAt: string };
export type LessonChecks = Partial<Record<"coverage" | "deduplication" | "validity" | "groups" | "total" | "addition" | "endpoints" | "between" | "sameSegment" | "explanation", string>>;
export type LessonAttempt = {
  id: string; questionId: string; number: number; first: boolean; response: LessonDraft;
  helpSnapshot: { adultHelp: AdultHelp; acknowledgedLevel: "I" | "P" | "E"; pendingDelivery: boolean; priorQuestionSeen: boolean; priorGraphSeen: boolean; priorExposureLevel: "none" | "seen" | "P" | "E" | "unknown"; independence: "I" | "P" | "E" | "unknown" };
  checks: LessonChecks; submittedAt: string;
};
export type StudentStep = {
  id: string; questionId: string; title: string;
  kind: "diagnostic" | "teaching" | "practice" | "assessment" | "reflection" | "review";
  graph: SegmentGraph | null; prompt: string;
  scaffold: { type: "group_table"; startLabels: string[] } | null; usesPreviousGraph: boolean;
  presentation?: { instructionChunks: string[]; expressionPreference: "point" | "written"; readingSupport: "self_read" | "adult_read" | "unknown"; density: "one_action" | "compact"; notice: string };
};
export type CurrentLessonStep = StudentStep & {
  responseKind: "enumeration" | "endpoints" | "same_segment" | "grouping" | "sum_check" | "explanation";
  context: { questionId: string; step: StudentStep; answer: LessonDraft | null } | null;
};
export type LessonDelivery = { deliveryId: string; helpId: string; kind: "instruction" | "hint"; level: "P" | "E"; text: string; status: "issued" | "acknowledged" };
export type KnowledgePracticeSummary = { id: string; title: string; reason: string; kind: "diagnostic" | "practice" | "review"; freshness: "fresh" | "seen" };
export type LessonSummary = {
  id: string; courseId: string; courseVersion: number; learnerId: string; learnerCardVersion: number;
  version: number; status: "active" | "paused" | "completed"; stepIndex: number; stepCount: number;
  createdAt: string; updatedAt: string; completedAt: string | null;
  purpose?: "formal" | "diagnostic"; preparationId?: string;
  practice?: KnowledgePracticeSummary;
};
export type LessonSession = LessonSummary & {
  currentStep: CurrentLessonStep | null; draft: LessonDraft | null; attempts: LessonAttempt[];
  feedback: { text: string; checks: LessonChecks } | null; delivery: LessonDelivery | null;
  capabilities: { canSubmit: boolean; canNext: boolean; canSkip: boolean; canPause: boolean; canResume: boolean; canRequestHelp: boolean; canClarifyConcept?: boolean };
  lastOperation: LessonReceipt | null;
  adaptation?: { ruleVersion: "segment-adaptation-v1"; route: "concept" | "duplicate" | "addition" | "enumeration" | "unobserved"; presentation: AdaptivePresentation; assessmentStatus: "not_yet_assessed" | "no_fresh_question" | "deferred" };
  conceptClarification?: { prompt: string; answer: "yes" | "no" | "unsure" | null };
};
export type LessonRecord = { session: LessonSummary; attempts: LessonAttempt[]; events: { id: string; sequence: number; kind: string; questionId: string | null; createdAt: string; data: Record<string, unknown> }[] };
export type LessonResult = { session: LessonSession; receipt: LessonReceipt; replayed: boolean };
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const text = (value: unknown, max = 20000): value is string => typeof value === "string" && value.length <= max;
const instant = (value: unknown): value is string => text(value, 50) && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const point = (value: unknown): value is string => text(value, 32) && /^[\p{L}\p{N}_-]+$/u.test(value);
const question = (value: unknown): value is string => text(value, 20) && /^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(value);
const actionNames = ["submit", "next", "skip", "pause", "resume", "request_help", "ack_help", "clarify_concept"] as const;
const adultHelp = ["none", "access_only", "math_hint", "answer", "unknown"];
function invalid(): never { throw new AuthApiError("invalid_response", "课堂回复不完整，请重新读取核对；已填写的草稿会保留。"); }
function badInput(): never { throw new AuthApiError("invalid_request", "课堂请求无效，请核对当前步骤与填写内容。"); }
function only(value: Record<string, unknown>, keys: readonly string[]) { return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)); }
function uuid(value: unknown): string { if (!isCourseId(value)) return badInput(); return value.toLowerCase(); }
function clone<T>(value: T): T { return structuredClone(value); }

export function parseLessonDraft(value: unknown): LessonDraft {
  if (!object(value) || !only(value, ["pairs", "pairEvents", "total", "text", "endpointIds", "betweenIds", "choice", "groupCounts", "adultHelp"]) ||
      !Array.isArray(value.pairs) || value.pairs.length > 300 || !value.pairs.every((pair) => object(pair) && only(pair, ["from", "to"]) && point(pair.from) && point(pair.to)) ||
      !Array.isArray(value.pairEvents) || value.pairEvents.length > 1000 || !value.pairEvents.every((event) => object(event) && only(event, ["kind", "from", "to"]) && ["add", "remove"].includes(String(event.kind)) && point(event.from) && point(event.to)) ||
      !(value.total === null || integer(value.total, 0, 10000)) || !validLearnerText(value.text, 4000, true) ||
      !Array.isArray(value.endpointIds) || value.endpointIds.length > 12 || !value.endpointIds.every(point) ||
      !Array.isArray(value.betweenIds) || value.betweenIds.length > 12 || !value.betweenIds.every(point) ||
      !(value.choice === null || value.choice === "same" || value.choice === "different") ||
      !Array.isArray(value.groupCounts) || value.groupCounts.length > 12 || !value.groupCounts.every((group) => object(group) && only(group, ["startId", "count"]) && point(group.startId) && (group.count === null || integer(group.count, 0, 10000))) ||
      !adultHelp.includes(String(value.adultHelp))) return invalid();
  return { ...clone(value), text: value.text.replace(/\r\n/g, "\n") } as LessonDraft;
}
export function parseLessonChecks(value: unknown): LessonChecks {
  if (!object(value)) return invalid();
  const allowed: Record<string, string[]> = {
    coverage: ["unobserved", "incomplete", "complete"], deduplication: ["unobserved", "unique", "repeated"], validity: ["unobserved", "valid", "invalid"],
    groups: ["unobserved", "correct", "incorrect"], total: ["unobserved", "correct", "incorrect"], addition: ["unobserved", "correct", "incorrect"],
    endpoints: ["unobserved", "correct", "incorrect"], between: ["unobserved", "correct", "incorrect"], sameSegment: ["unobserved", "correct", "incorrect"], explanation: ["unobserved", "recorded"],
  };
  for (const [key, status] of Object.entries(value)) if (!allowed[key]?.includes(String(status))) return invalid();
  return { ...value } as LessonChecks;
}
function parseReceipt(value: unknown): LessonReceipt {
  if (!object(value) || !isCourseId(value.clientRequestId) || !["start", ...actionNames].includes(String(value.action)) || !integer(value.sessionVersion, 1) || !instant(value.appliedAt)) return invalid();
  return { clientRequestId: value.clientRequestId, action: value.action as LessonReceipt["action"], sessionVersion: value.sessionVersion, appliedAt: value.appliedAt };
}
function parseSummary(value: unknown, expectedId?: string): LessonSummary {
  const adaptive = object(value) && Object.hasOwn(value, "purpose");
  const shortPractice = object(value) && Object.hasOwn(value, "practice");
  let practice: KnowledgePracticeSummary | undefined;
  if (shortPractice) {
    const p = value.practice;
    if (adaptive || !object(p) || !only(p, ["id", "title", "reason", "kind", "freshness"]) || !isCourseId(p.id)
      || !validLearnerText(p.title, 240) || !p.title.trim() || !validLearnerText(p.reason, 2000) || !p.reason.trim()
      || !["diagnostic", "practice", "review"].includes(String(p.kind)) || !["fresh", "seen"].includes(String(p.freshness))) return invalid();
    practice = clone(p) as KnowledgePracticeSummary;
  }
  if (!object(value) || !isCourseId(value.id) || (expectedId && value.id.toLowerCase() !== expectedId.toLowerCase()) || !isCourseId(value.courseId) || value.courseVersion !== 1 ||
      !isCourseId(value.learnerId) || !integer(value.learnerCardVersion, 1) || !integer(value.version, 1) || !["active", "paused", "completed"].includes(String(value.status)) ||
      (adaptive ? !integer(value.stepCount, 1, 16) || !["formal", "diagnostic"].includes(String(value.purpose)) || !isCourseId(value.preparationId) : (shortPractice ? !integer(value.stepCount, 1, 3) : value.stepCount !== 7) || Object.hasOwn(value, "preparationId")) || !integer(value.stepIndex, 0, Number(value.stepCount)) || !instant(value.createdAt) || !instant(value.updatedAt) ||
      (value.status === "completed" ? !instant(value.completedAt) : value.completedAt !== null)) return invalid();
  return { id: value.id.toLowerCase(), courseId: value.courseId.toLowerCase(), courseVersion: 1, learnerId: value.learnerId.toLowerCase(), learnerCardVersion: value.learnerCardVersion,
    version: value.version, status: value.status as LessonSummary["status"], stepIndex: value.stepIndex, stepCount: value.stepCount as number, createdAt: value.createdAt, updatedAt: value.updatedAt, completedAt: value.completedAt as string | null,
    ...(adaptive ? { purpose: value.purpose as "formal" | "diagnostic", preparationId: value.preparationId as string } : {}), ...(practice ? { practice } : {}) };
}
function parseStep(value: unknown, current = false): StudentStep {
  if (!object(value) || !only(value, ["id", "questionId", "title", "kind", "graph", "prompt", "scaffold", "usesPreviousGraph", ...(Object.hasOwn(value, "presentation") ? ["presentation"] : []), ...(current ? ["responseKind", "context"] : [])]) || !question(value.id) || !question(value.questionId) || value.id !== value.questionId || !text(value.title, 240) || !value.title ||
      !["diagnostic", "teaching", "practice", "assessment", "reflection", "review"].includes(String(value.kind)) || !text(value.prompt) || !value.prompt || typeof value.usesPreviousGraph !== "boolean") return invalid();
  const graph = parseSegmentGraph(value.graph);
  let scaffold: StudentStep["scaffold"] = null;
  if (value.scaffold !== null) {
    if (!object(value.scaffold) || value.scaffold.type !== "group_table" || !Array.isArray(value.scaffold.startLabels) || !value.scaffold.startLabels.every(point) || !graph ||
        !value.scaffold.startLabels.every((label) => graph.positions.some((position) => position.label === label))) return invalid();
    scaffold = { type: "group_table", startLabels: [...value.scaffold.startLabels] as string[] };
  }
  if (["answer", "teacher", "parentScript", "expectedTotal", "preview", "futureSteps"].some((key) => Object.hasOwn(value, key))) return invalid();
  let presentation: StudentStep["presentation"];
  if (Object.hasOwn(value, "presentation")) {
    const v = value.presentation;
    if (!object(v) || !only(v, ["instructionChunks", "expressionPreference", "readingSupport", "density", "notice"]) || !Array.isArray(v.instructionChunks) || v.instructionChunks.length === 0 || v.instructionChunks.length > 100 || !v.instructionChunks.every((chunk) => text(chunk) && chunk.length > 0) || !["point", "written"].includes(String(v.expressionPreference)) || !["self_read", "adult_read", "unknown"].includes(String(v.readingSupport)) || !["one_action", "compact"].includes(String(v.density)) || !text(v.notice) || !v.notice) return invalid();
    presentation = structuredClone(v) as StudentStep["presentation"];
  }
  return { id: value.id, questionId: value.questionId, title: value.title, kind: value.kind as StudentStep["kind"], graph, prompt: value.prompt, scaffold, usesPreviousGraph: value.usesPreviousGraph, ...(presentation ? { presentation } : {}) };
}
function parseAttempt(value: unknown): LessonAttempt {
  if (!object(value) || !isCourseId(value.id) || !question(value.questionId) || !integer(value.number, 1) || typeof value.first !== "boolean" || value.first !== (value.number === 1) || !instant(value.submittedAt) || !object(value.helpSnapshot)) return invalid();
  const help = value.helpSnapshot;
  if (!adultHelp.includes(String(help.adultHelp)) || !["I", "P", "E"].includes(String(help.acknowledgedLevel)) || typeof help.pendingDelivery !== "boolean" ||
      typeof help.priorQuestionSeen !== "boolean" || typeof help.priorGraphSeen !== "boolean" || !["none", "seen", "P", "E", "unknown"].includes(String(help.priorExposureLevel)) || !["I", "P", "E", "unknown"].includes(String(help.independence))) return invalid();
  return { id: value.id, questionId: value.questionId, number: value.number, first: value.first, response: parseLessonDraft(value.response), helpSnapshot: {
    adultHelp: help.adultHelp as AdultHelp, acknowledgedLevel: help.acknowledgedLevel as "I" | "P" | "E", pendingDelivery: help.pendingDelivery,
    priorQuestionSeen: help.priorQuestionSeen, priorGraphSeen: help.priorGraphSeen, priorExposureLevel: help.priorExposureLevel as LessonAttempt["helpSnapshot"]["priorExposureLevel"], independence: help.independence as LessonAttempt["helpSnapshot"]["independence"],
  }, checks: parseLessonChecks(value.checks), submittedAt: value.submittedAt };
}
export function parseLessonSession(value: unknown, expectedId?: string): LessonSession {
  const base = parseSummary(value, expectedId);
  if (!object(value) || !only(value, ["id", "courseId", "courseVersion", "learnerId", "learnerCardVersion", "version", "status", "stepIndex", "stepCount", "createdAt", "updatedAt", "completedAt", "currentStep", "draft", "attempts", "feedback", "delivery", "capabilities", "lastOperation", ...(base.purpose ? ["purpose", "preparationId"] : []), ...(base.practice ? ["practice"] : []), ...(Object.hasOwn(value, "adaptation") ? ["adaptation"] : []), ...(Object.hasOwn(value, "conceptClarification") ? ["conceptClarification"] : [])]) || !Array.isArray(value.attempts) || value.attempts.length > 1000 || !object(value.capabilities)) return invalid();
  let currentStep: CurrentLessonStep | null = null;
  if (value.currentStep !== null) {
    const raw = value.currentStep;
    const step = parseStep(raw, true);
    if (!object(raw) || !["enumeration", "endpoints", "same_segment", "grouping", "sum_check", "explanation"].includes(String(raw.responseKind))) return invalid();
    let context: CurrentLessonStep["context"] = null;
    if (raw.context !== null) {
      if (!object(raw.context) || !["I01", "I02"].includes(String(raw.context.questionId))) return invalid();
      const contextStep = parseStep(raw.context.step);
      if (contextStep.questionId !== raw.context.questionId || !contextStep.graph) return invalid();
      context = { questionId: contextStep.questionId, step: contextStep, answer: raw.context.answer === null ? null : parseLessonDraft(raw.context.answer) };
    }
    if (step.usesPreviousGraph !== (context !== null)) return invalid();
    currentStep = { ...step, responseKind: raw.responseKind as CurrentLessonStep["responseKind"], context };
  }
  if ((base.status === "completed") !== (currentStep === null)) return invalid();
  let feedback: LessonSession["feedback"] = null;
  if (value.feedback !== null) {
    if (!object(value.feedback) || !text(value.feedback.text)) return invalid();
    feedback = { text: value.feedback.text, checks: parseLessonChecks(value.feedback.checks) };
  }
  let delivery: LessonDelivery | null = null;
  if (value.delivery !== null) {
    const raw = value.delivery;
    if (!object(raw) || !isCourseId(raw.deliveryId) || !text(raw.helpId, 100) || !["instruction", "hint"].includes(String(raw.kind)) || !["P", "E"].includes(String(raw.level)) || !text(raw.text) || !raw.text || !["issued", "acknowledged"].includes(String(raw.status))) return invalid();
    delivery = { deliveryId: raw.deliveryId, helpId: raw.helpId, kind: raw.kind as LessonDelivery["kind"], level: raw.level as "P" | "E", text: raw.text, status: raw.status as LessonDelivery["status"] };
  }
  const capabilities = value.capabilities;
  const keys = ["canSubmit", "canNext", "canSkip", "canPause", "canResume", "canRequestHelp"] as const;
  if (!keys.every((key) => typeof capabilities[key] === "boolean")) return invalid();
  if (Object.hasOwn(capabilities, "canClarifyConcept") && typeof capabilities.canClarifyConcept !== "boolean") return invalid();
  let adaptation: LessonSession["adaptation"];
  if (Object.hasOwn(value, "adaptation")) {
    if (base.purpose !== "formal") return invalid();
    const v = value.adaptation;
    if (!object(v) || !only(v, ["ruleVersion", "route", "presentation", "assessmentStatus"]) || v.ruleVersion !== "segment-adaptation-v1" || !["concept", "duplicate", "addition", "enumeration", "unobserved"].includes(String(v.route)) || !["not_yet_assessed", "no_fresh_question", "deferred"].includes(String(v.assessmentStatus))) return invalid();
    adaptation = { ruleVersion: "segment-adaptation-v1", route: v.route as NonNullable<LessonSession["adaptation"]>["route"], presentation: parseAdaptivePresentation(v.presentation), assessmentStatus: v.assessmentStatus as NonNullable<LessonSession["adaptation"]>["assessmentStatus"] };
  }
  if (base.purpose === "formal" && !adaptation) return invalid();
  let conceptClarification: LessonSession["conceptClarification"];
  if (Object.hasOwn(value, "conceptClarification")) {
    const v = value.conceptClarification;
    if (!object(v) || !only(v, ["prompt", "answer"]) || !text(v.prompt) || !(v.answer === null || ["yes", "no", "unsure"].includes(String(v.answer)))) return invalid();
    conceptClarification = { prompt: v.prompt, answer: v.answer as "yes" | "no" | "unsure" | null };
  }
  return { ...base, currentStep, draft: value.draft === null ? null : parseLessonDraft(value.draft), attempts: value.attempts.map(parseAttempt), feedback, delivery,
    capabilities: { ...Object.fromEntries(keys.map((key) => [key, capabilities[key]])), ...(Object.hasOwn(capabilities, "canClarifyConcept") ? { canClarifyConcept: capabilities.canClarifyConcept as boolean } : {}) } as LessonSession["capabilities"], lastOperation: value.lastOperation === null ? null : parseReceipt(value.lastOperation), ...(adaptation ? { adaptation } : {}), ...(conceptClarification ? { conceptClarification } : {}) };
}

export function createLessonApi(request: Request, setId: string) {
  const root = `/v1/study/sets/${uuid(setId)}`;
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const value = await request<unknown>(path, options); throwIfAborted(options.signal); return value; }
  function result(value: unknown, sessionId?: string, expectedRequest?: string): LessonResult {
    if (!object(value)) return invalid();
    const session = parseLessonSession(value.session, sessionId), receipt = parseReceipt(value.receipt);
    if (expectedRequest && receipt.clientRequestId.toLowerCase() !== expectedRequest.toLowerCase()) return invalid();
    if (receipt.sessionVersion > session.version || (value.replayed !== undefined && typeof value.replayed !== "boolean")) return invalid();
    return { session, receipt, replayed: value.replayed === true };
  }
  return {
    async start(courseId: string, input: { clientRequestId: string; expectedCourseVersion: 1; childChoice?: ChildLessonChoice; adultAvailability?: AdultAvailability }, signal?: AbortSignal) {
      const course = uuid(courseId);
      if (!object(input) || !isCourseId(input.clientRequestId) || input.expectedCourseVersion !== 1 || Object.keys(input).some((key) => !["clientRequestId", "expectedCourseVersion", "childChoice", "adultAvailability"].includes(key)) || (input.childChoice !== undefined && (!validChildLessonChoice(input.childChoice) || Object.keys(input.childChoice).length === 0)) || (input.adultAvailability !== undefined && !["present", "start_only", "none"].includes(input.adultAvailability))) return badInput();
      const value = result(await call(`${root}/courses/${course}/sessions`, { method: "POST", body: { ...input }, signal }), undefined, input.clientRequestId);
      if (value.session.courseId !== course || value.receipt.action !== "start") return invalid();
      return value;
    },
    async load(sessionId: string, signal?: AbortSignal) {
      const session = uuid(sessionId), value = await call(`${root}/lesson-sessions/${session}`, { signal });
      if (!object(value)) return invalid(); return parseLessonSession(value.session, session);
    },
    async action(sessionId: string, input: LessonAction, signal?: AbortSignal) {
      const session = uuid(sessionId);
      if (!object(input) || !isCourseId(input.clientRequestId) || !integer(input.expectedVersion, 1) || !question(input.stepId) || !actionNames.includes(input.action)) return badInput();
      const extra = input.action === "submit" ? ["answer"] : input.action === "clarify_concept" ? ["answer", "adultHelp"] : ["pause", "skip"].includes(input.action) ? ["draft"] : input.action === "ack_help" ? ["deliveryId"] : input.action === "resume" && input.adultAvailability !== undefined ? ["adultAvailability"] : [];
      if (!only(input as unknown as Record<string, unknown>, ["clientRequestId", "expectedVersion", "stepId", "action", ...extra])) return badInput();
      try { if (input.action === "submit") parseLessonDraft(input.answer); if ((input.action === "pause" || input.action === "skip") && input.draft !== null) parseLessonDraft(input.draft); } catch { return badInput(); }
      if (input.action === "ack_help" && !isCourseId(input.deliveryId)) return badInput();
      if (input.action === "clarify_concept" && (!["yes", "no", "unsure"].includes(input.answer) || !adultHelp.includes(input.adultHelp))) return badInput();
      if (input.action === "resume" && input.adultAvailability !== undefined && !["present", "start_only", "none"].includes(input.adultAvailability)) return badInput();
      const value = result(await call(`${root}/lesson-sessions/${session}/actions`, { method: "POST", body: clone(input), signal }), session, input.clientRequestId);
      if (value.receipt.action !== input.action) return invalid(); return value;
    },
    async receipt(sessionId: string, clientRequestId: string, signal?: AbortSignal) { return result(await call(`${root}/lesson-sessions/${uuid(sessionId)}/actions/${uuid(clientRequestId)}`, { signal }), sessionId, clientRequestId); },
    async record(sessionId: string, signal?: AbortSignal): Promise<LessonRecord> {
      const session = uuid(sessionId), value = await call(`${root}/lesson-sessions/${session}/record`, { signal });
      if (!object(value) || !object(value.record) || !Array.isArray(value.record.attempts) || !Array.isArray(value.record.events)) return invalid();
      const raw = value.record;
      const events = (raw.events as unknown[]).map((event) => {
        if (!object(event) || !isCourseId(event.id) || !integer(event.sequence, 1) || !text(event.kind, 100) || !(event.questionId === null || question(event.questionId)) || !instant(event.createdAt) || !object(event.data)) return invalid();
        return { id: event.id, sequence: event.sequence, kind: event.kind, questionId: event.questionId as string | null, createdAt: event.createdAt, data: clone(event.data) };
      });
      return { session: parseSummary(raw.session, session), attempts: (raw.attempts as unknown[]).map(parseAttempt), events };
    },
  };
}
