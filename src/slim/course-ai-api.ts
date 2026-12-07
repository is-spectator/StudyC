import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { isClassroomId, parseClassroomResult, type ClassroomResult } from "./course-market-api.ts";

export interface CourseAiTurn { id: string; question: string; status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted"; disposition: "active" | "applied" | "discarded"; sessionVersion: number; stepId: string; errorCode: string | null; createdAt: string }
export interface CourseAiQuestion { clientRequestId: string; expectedVersion: number; stepId: string; text: string }
export interface CourseAiRetry { clientRequestId: string }
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, list: string[]) => Object.keys(v).length === list.length && list.every(k => Object.hasOwn(v, k));
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= 2147483646;
const stepId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 120;
export const normalizedCourseQuestion = (v: string) => v.replace(/\r\n/g, "\n").trim();
export function validCourseQuestionText(v: unknown): v is string { return typeof v === "string" && v.length <= 1000 && normalizedCourseQuestion(v).length > 0 && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v.replace(/\r\n/g, "\n")); }
export function validCourseAiQuestion(v: unknown): v is CourseAiQuestion { return object(v) && keys(v, ["clientRequestId", "expectedVersion", "stepId", "text"]) && isClassroomId(v.clientRequestId) && positive(v.expectedVersion) && stepId(v.stepId) && validCourseQuestionText(v.text); }
export function validCourseAiRetry(v: unknown): v is CourseAiRetry { return object(v) && keys(v, ["clientRequestId"]) && isClassroomId(v.clientRequestId); }
function invalid(): never { throw new AuthApiError("invalid_response", "AI 状态回复不完整。原问题仍保留，请重新核对。"); }
function bad(): never { throw new AuthApiError("invalid_request", "提问内容无效，请检查后再试。"); }
export function parseCourseAiTurn(v: unknown, expectedId?: string): CourseAiTurn {
  if (!object(v) || !keys(v, ["id", "question", "status", "disposition", "sessionVersion", "stepId", "errorCode", "createdAt"]) || !isClassroomId(v.id) || expectedId && v.id !== expectedId || !validCourseQuestionText(v.question) || normalizedCourseQuestion(v.question) !== v.question || !["queued", "running", "succeeded", "failed", "cancelled", "interrupted"].includes(String(v.status)) || !["active", "applied", "discarded"].includes(String(v.disposition)) || !positive(v.sessionVersion) || !stepId(v.stepId) || !(v.errorCode === null || typeof v.errorCode === "string" && /^[a-z_]{1,80}$/.test(v.errorCode)) || typeof v.createdAt !== "string" || !/^\d{4}-\d\d-\d\dT/.test(v.createdAt) || !Number.isFinite(Date.parse(v.createdAt))) return invalid();
  if (v.disposition === "applied" && v.status !== "succeeded") return invalid();
  return structuredClone(v) as unknown as CourseAiTurn;
}
export const courseAiIsPolling = (turn: CourseAiTurn) => turn.disposition === "active" && (turn.status === "queued" || turn.status === "running");
export const courseAiIsOutdated = (turn: CourseAiTurn, current: { version: number; currentStep: { id: string } | null }) => turn.disposition === "discarded" || turn.disposition !== "applied" && (turn.sessionVersion !== current.version || turn.stepId !== current.currentStep?.id);
export function createCourseAiApi<Result extends { receipt: { action: string } } = ClassroomResult>(request: Request, sessionId: string,
  parseResult: (value: unknown, expectedId?: string) => Result = parseClassroomResult as unknown as (value: unknown, expectedId?: string) => Result) {
  if (!isClassroomId(sessionId)) return bad(); const base = `/v1/study/classroom-sessions/${sessionId.toLowerCase()}/ai-turns`;
  const id = (v: string) => isClassroomId(v) ? v.toLowerCase() : bad();
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const v = await request<unknown>(base + path, options); throwIfAborted(options.signal); return v; }
  function turn(v: unknown, expectedId?: string, replayed = false) { if (!object(v) || !keys(v, replayed ? ["turn", "replayed"] : ["turn"]) || replayed && typeof v.replayed !== "boolean") return invalid(); return { turn: parseCourseAiTurn(v.turn, expectedId), replayed: replayed ? v.replayed as boolean : false }; }
  return {
    async list(signal?: AbortSignal) { const v = await call("", { signal }); if (!object(v) || !keys(v, ["available", "items"]) || typeof v.available !== "boolean" || !Array.isArray(v.items) || v.items.length > 100) return invalid(); const items = v.items.map(t => parseCourseAiTurn(t)); if (new Set(items.map(t => t.id)).size !== items.length) return invalid(); return { available: v.available, items }; },
    async create(input: CourseAiQuestion, signal?: AbortSignal) { if (!validCourseAiQuestion(input)) return bad(); const result = turn(await call("", { method: "POST", body: structuredClone(input), signal }), undefined, true); if (result.turn.sessionVersion !== input.expectedVersion || result.turn.stepId !== input.stepId || result.turn.question !== normalizedCourseQuestion(input.text)) return invalid(); return result; },
    async get(turnId: string, signal?: AbortSignal) { return turn(await call(`/${id(turnId)}`, { signal }), turnId).turn; },
    async apply(turnId: string, signal?: AbortSignal): Promise<Result> { const result = parseResult(await call(`/${id(turnId)}/apply`, { method: "POST", body: {}, signal }), sessionId); if (result.receipt.action !== "request_help") return invalid(); return result; },
    async cancel(turnId: string, signal?: AbortSignal) { return turn(await call(`/${id(turnId)}/cancel`, { method: "POST", body: {}, signal }), turnId).turn; },
    async retry(turnId: string, input: CourseAiRetry, signal?: AbortSignal) { if (!validCourseAiRetry(input)) return bad(); return turn(await call(`/${id(turnId)}/retry`, { method: "POST", body: structuredClone(input), signal }), turnId, true); },
  };
}
