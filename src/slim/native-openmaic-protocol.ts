import { validPracticeDraft, validReviewedDraft, type AdultHelp, type NativeDraft } from "./reviewed-classroom-api.ts";

export const NATIVE_LESSON_PROTOCOL = "studyc.openmaic.lesson.v1";
export type NativeLaunch = { runtime: "openmaic-native.v1"; sessionId: string; nonce: string; url: string };
export function parseNativeLaunch(value: unknown, sessionId: string): NativeLaunch {
  const v = value as NativeLaunch;
  if (!v || v.runtime !== "openmaic-native.v1" || v.sessionId !== sessionId || typeof v.nonce !== "string" || !/^[a-f0-9]{64}$/.test(v.nonce) || typeof v.url !== "string") throw Error("课堂暂时无法打开，请重试。");
  const url = new URL(v.url);
  if (url.username || url.password || url.pathname !== `/studyc/classroom/${sessionId}` || url.hash || url.search
    || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw Error("课堂链接无效，请从“我的课程”重新进入。");
  return v;
}
export type NativeLessonAction = {
  protocol: typeof NATIVE_LESSON_PROTOCOL; type: "studyc:lesson:action"; sessionId: string; nonce: string; requestId: string;
  action: "save_draft" | "submit" | "next" | "request_help" | "ack_help" | "pause" | "resume" | "finish" | "leave" | "practice_save_draft" | "practice_submit" | "practice_request_help" | "practice_ack_help" | "select_practice";
  expectedVersion: number; stepId: string | null; draftRevision: number; answer: NativeDraft | null; edited: boolean; deliveryId?: string;
  adultHelp?: AdultHelp; practiceId?: string | null; direction?: "harder" | "easier" | "original";
};
export type NativeLessonDraft = Omit<NativeLessonAction, "type" | "action" | "requestId" | "deliveryId" | "adultHelp" | "direction"> & { type: "studyc:lesson:draft"; stepId: string; edited: true };
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const integer = (v: unknown, min = 0) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= 2147483646;
const step = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 120;
function envelope(m: NativeLessonAction | NativeLessonDraft) {
  return m.protocol === NATIVE_LESSON_PROTOCOL && uuid(m.sessionId) && typeof m.nonce === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(m.nonce)
    && integer(m.expectedVersion, 1) && integer(m.draftRevision) && typeof m.edited === "boolean" && (m.practiceId == null ? m.answer === null || validReviewedDraft(m.answer) : uuid(m.practiceId) && (m.answer === null || validPracticeDraft(m.answer)));
}
/** The URL is verified by parseNativeLaunch; identity alone never replaces the live frame check. */
export function isTrustedNativeEvent(event: { source: unknown; origin: string; data: unknown }, source: unknown, launch: NativeLaunch): boolean {
  if (!source || event.source !== source || event.origin !== new URL(launch.url).origin || !event.data || typeof event.data !== "object") return false;
  const m = event.data as Record<string, unknown>;
  return m.protocol === NATIVE_LESSON_PROTOCOL && m.sessionId === launch.sessionId && m.nonce === launch.nonce;
}
export function isNativeLessonAction(v: unknown): v is NativeLessonAction {
  if (!v || typeof v !== "object") return false;
  const m = v as NativeLessonAction;
  const fields = ["protocol", "type", "sessionId", "nonce", "requestId", "action", "expectedVersion", "stepId", "draftRevision", "answer", "edited", ...(["ack_help", "practice_ack_help"].includes(m.action) ? ["deliveryId"] : []), ...(Object.hasOwn(m, "practiceId") ? ["practiceId"] : []), ...(m.action === "select_practice" ? ["direction"] : []),
    ...(["submit", "practice_submit"].includes(m.action) && Object.hasOwn(m, "adultHelp") ? ["adultHelp"] : [])];
  return Object.keys(m).length === fields.length && fields.every(k => Object.hasOwn(m, k)) && envelope(m)
    && m.type === "studyc:lesson:action" && uuid(m.requestId) && (step(m.stepId) || m.action === "leave" && m.stepId === null)
    && ["save_draft", "submit", "next", "request_help", "ack_help", "pause", "resume", "finish", "leave", "practice_save_draft", "practice_submit", "practice_request_help", "practice_ack_help", "select_practice"].includes(m.action)
    && (!["ack_help", "practice_ack_help"].includes(m.action) || uuid(m.deliveryId)) && (!["submit", "practice_submit"].includes(m.action) || m.answer !== null)
    && (!m.action.startsWith("practice_") || uuid(m.practiceId))
    && (m.practiceId == null || !["save_draft", "submit", "next", "request_help", "ack_help"].includes(m.action))
    && (m.action !== "select_practice" || ["harder", "easier", "original"].includes(m.direction as string))
    && (!Object.hasOwn(m, "adultHelp") || ["unknown", "none", "access_only", "math_hint", "answer"].includes(m.adultHelp as string));
}
export function isNativeLessonDraft(v: unknown): v is NativeLessonDraft {
  if (!v || typeof v !== "object") return false;
  const m = v as NativeLessonDraft, fields = ["protocol", "type", "sessionId", "nonce", "expectedVersion", "stepId", "draftRevision", "answer", "edited", ...(Object.hasOwn(m, "practiceId") ? ["practiceId"] : [])];
  return Object.keys(m).length === fields.length && fields.every(k => Object.hasOwn(m, k)) && envelope(m)
    && m.type === "studyc:lesson:draft" && step(m.stepId) && m.edited === true;
}
export function isNativeAiExposure(v: unknown): v is { type: "studyc:native:ai-exposure"; requestId: string; deliveryId: string; nativeRequestId?: string } {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return m.type === "studyc:native:ai-exposure" && uuid(m.requestId) && uuid(m.deliveryId) && (m.nativeRequestId === undefined || uuid(m.nativeRequestId));
}
export function isNativeBeforeChat(v: unknown): v is { type: "studyc:native:before-chat"; requestId: string } {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>, fields = ["protocol", "type", "sessionId", "nonce", "requestId"];
  return Object.keys(m).length === fields.length && fields.every(k => Object.hasOwn(m, k)) &&
    m.protocol === NATIVE_LESSON_PROTOCOL && uuid(m.sessionId) && typeof m.nonce === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(m.nonce) &&
    m.type === "studyc:native:before-chat" && uuid(m.requestId);
}

export function isNativePracticeUpdated(v: unknown): v is { type: "studyc:native:practice-updated"; requestId: string; practiceId: string | null; sessionVersion: number } {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return m.type === "studyc:native:practice-updated" && uuid(m.requestId) && (m.practiceId === null || uuid(m.practiceId)) && integer(m.sessionVersion, 1);
}
export function isNativeRequestFinished(v: unknown): v is { type: "studyc:native:request-finished"; requestId: string } {
  return !!v && typeof v === "object" && "type" in v && v.type === "studyc:native:request-finished" && "requestId" in v && uuid(v.requestId);
}
