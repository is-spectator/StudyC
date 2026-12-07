import { validReviewedDraft, type AdultHelp, type ReviewedDraft } from "./reviewed-classroom-api.ts";

export const NATIVE_LESSON_PROTOCOL = "studyc.openmaic.lesson.v1";
export type NativeLaunch = { runtime: "openmaic-native.v1"; sessionId: string; nonce: string; url: string };
export function parseNativeLaunch(value: unknown, sessionId: string): NativeLaunch {
  const v = value as NativeLaunch;
  if (!v || v.runtime !== "openmaic-native.v1" || v.sessionId !== sessionId || typeof v.nonce !== "string" || !/^[a-f0-9]{64}$/.test(v.nonce) || typeof v.url !== "string") throw Error("原生课堂入口回复不完整。");
  const url = new URL(v.url);
  if (url.username || url.password || url.pathname !== `/studyc/classroom/${sessionId}` || url.hash || url.search
    || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw Error("原生课堂地址不正确。");
  return v;
}
export type NativeLessonAction = {
  protocol: typeof NATIVE_LESSON_PROTOCOL; type: "studyc:lesson:action"; sessionId: string; nonce: string; requestId: string;
  action: "save_draft" | "submit" | "next" | "request_help" | "ack_help" | "pause" | "resume" | "finish" | "leave";
  expectedVersion: number; stepId: string | null; draftRevision: number; answer: ReviewedDraft | null; edited: boolean; deliveryId?: string;
  adultHelp?: AdultHelp;
};
export type NativeLessonDraft = Omit<NativeLessonAction, "type" | "action" | "requestId" | "deliveryId" | "adultHelp"> & { type: "studyc:lesson:draft"; stepId: string; edited: true };
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const integer = (v: unknown, min = 0) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= 2147483646;
const step = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 120;
function envelope(m: NativeLessonAction | NativeLessonDraft) {
  return m.protocol === NATIVE_LESSON_PROTOCOL && uuid(m.sessionId) && typeof m.nonce === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(m.nonce)
    && integer(m.expectedVersion, 1) && integer(m.draftRevision) && typeof m.edited === "boolean" && (m.answer === null || validReviewedDraft(m.answer));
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
  const fields = ["protocol", "type", "sessionId", "nonce", "requestId", "action", "expectedVersion", "stepId", "draftRevision", "answer", "edited", ...(m.action === "ack_help" ? ["deliveryId"] : []),
    ...(m.action === "submit" && Object.hasOwn(m, "adultHelp") ? ["adultHelp"] : [])];
  return Object.keys(m).length === fields.length && fields.every(k => Object.hasOwn(m, k)) && envelope(m)
    && m.type === "studyc:lesson:action" && uuid(m.requestId) && (step(m.stepId) || m.action === "leave" && m.stepId === null)
    && ["save_draft", "submit", "next", "request_help", "ack_help", "pause", "resume", "finish", "leave"].includes(m.action)
    && (m.action !== "ack_help" || uuid(m.deliveryId)) && (m.action !== "submit" || m.answer !== null)
    && (!Object.hasOwn(m, "adultHelp") || ["unknown", "none", "access_only", "math_hint", "answer"].includes(m.adultHelp as string));
}
export function isNativeLessonDraft(v: unknown): v is NativeLessonDraft {
  if (!v || typeof v !== "object") return false;
  const m = v as NativeLessonDraft, fields = ["protocol", "type", "sessionId", "nonce", "expectedVersion", "stepId", "draftRevision", "answer", "edited"];
  return Object.keys(m).length === fields.length && fields.every(k => Object.hasOwn(m, k)) && envelope(m)
    && m.type === "studyc:lesson:draft" && step(m.stepId) && m.edited === true;
}
export function isNativeAiExposure(v: unknown): v is { type: "studyc:native:ai-exposure"; requestId: string; deliveryId: string } {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return m.type === "studyc:native:ai-exposure" && uuid(m.requestId) && uuid(m.deliveryId);
}
export function isNativeBeforeChat(v: unknown): v is { type: "studyc:native:before-chat"; requestId: string } {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>, fields = ["protocol", "type", "sessionId", "nonce", "requestId"];
  return Object.keys(m).length === fields.length && fields.every(k => Object.hasOwn(m, k)) &&
    m.protocol === NATIVE_LESSON_PROTOCOL && uuid(m.sessionId) && typeof m.nonce === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(m.nonce) &&
    m.type === "studyc:native:before-chat" && uuid(m.requestId);
}
