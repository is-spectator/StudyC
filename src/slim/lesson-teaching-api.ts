import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { isCourseId } from "./reviewed-course-api.ts";
import { parseLessonSession, type LessonSession, type LessonReceipt } from "./lesson-api.ts";

export type LessonTeachingTurn = {
  id: string; jobId: string; sessionId: string; sessionVersion: number; stepId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  disposition: "active" | "discarded" | "delivered"; suggestsPause: boolean;
  deliveryId: string | null; deliveredSessionVersion: number | null; errorCode: string | null;
  createdAt: string; updatedAt: string;
  knowledgeAdvice?: { action: "help" | "pause" | "try" | "practice"; reason: string; practiceTitle: string | null };
};
export type TeachingRequest = { clientRequestId: string; expectedSessionVersion: number };
export type TeachingApplyResult = { status: "stale"; session: LessonSession; turn: LessonTeachingTurn } |
  { status: "applied"; session: LessonSession; turn: LessonTeachingTurn; receipt: LessonReceipt; replayed: boolean };
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const version = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v < 2147483647;
const instant = (v: unknown): v is string => typeof v === "string" && v.length < 60 && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
function invalid(): never { throw new AuthApiError("invalid_response", "小C的回复需要重新核对；你的作答草稿仍然保留。"); }
function id(v: unknown): string { if (!isCourseId(v)) throw new AuthApiError("invalid_request", "请核对当前课堂。"); return v.toLowerCase(); }
function input(v: TeachingRequest) { if (!object(v) || !only(v, ["clientRequestId", "expectedSessionVersion"]) || !version(v.expectedSessionVersion)) throw new AuthApiError("invalid_request", "请核对当前课堂版本。"); return { clientRequestId: id(v.clientRequestId), expectedSessionVersion: v.expectedSessionVersion }; }
export function parseLessonTeachingTurn(value: unknown, sessionId: string, turnId?: string): LessonTeachingTurn {
  if (!object(value) || !only(value, ["id", "jobId", "sessionId", "sessionVersion", "stepId", "status", "disposition", "suggestsPause", "deliveryId", "deliveredSessionVersion", "errorCode", "createdAt", "updatedAt", ...(Object.hasOwn(value,"knowledgeAdvice") ? ["knowledgeAdvice"] : [])]) ||
      !isCourseId(value.id) || !isCourseId(value.jobId) || value.sessionId !== sessionId || (turnId && value.id !== turnId) || !version(value.sessionVersion) ||
      typeof value.stepId !== "string" || !/^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(value.stepId) ||
      !["queued", "running", "succeeded", "failed", "cancelled", "interrupted"].includes(String(value.status)) || !["active", "discarded", "delivered"].includes(String(value.disposition)) ||
      typeof value.suggestsPause !== "boolean" || !(value.deliveryId === null || isCourseId(value.deliveryId)) || !(value.deliveredSessionVersion === null || version(value.deliveredSessionVersion)) ||
      !(value.errorCode === null || typeof value.errorCode === "string" && value.errorCode.length <= 100) || !instant(value.createdAt) || !instant(value.updatedAt)) return invalid();
  if ((value.disposition === "delivered") !== (value.deliveredSessionVersion !== null) ||
      (value.disposition !== "delivered" && value.deliveryId !== null) ||
      (value.suggestsPause && (value.disposition !== "active" || value.status !== "succeeded"))) return invalid();
  if (Object.hasOwn(value, "knowledgeAdvice")) {
    const advice = value.knowledgeAdvice;
    if (!object(advice) || !only(advice, ["action", "reason", "practiceTitle"]) || !["help", "pause", "try", "practice"].includes(String(advice.action))
      || typeof advice.reason !== "string" || !advice.reason.trim() || advice.reason.length > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(advice.reason)
      || value.status !== "succeeded" || value.disposition === "discarded"
      || (advice.action === "practice" ? typeof advice.practiceTitle !== "string" || !advice.practiceTitle.trim() || advice.practiceTitle.length > 240 : advice.practiceTitle !== null)
      || (value.disposition === "active" && value.suggestsPause !== (advice.action === "pause"))
      || (value.deliveryId !== null && advice.action !== "help")) return invalid();
  }
  return structuredClone(value) as LessonTeachingTurn;
}
export function teachingTurnIsCurrent(turn: LessonTeachingTurn, session: Pick<LessonSession, "id" | "version" | "status" | "currentStep">) {
  return session.status === "active" && turn.sessionId === session.id && turn.sessionVersion === session.version && turn.stepId === session.currentStep?.id && turn.disposition === "active";
}
/** A replay can return the first window's receipt. Authority is turn/session/version, not the retry key. */
export function parseTeachingApplyResult(value: unknown, sessionId: string, turnId: string): TeachingApplyResult {
  if (!object(value) || !["applied", "stale"].includes(String(value.status)) || !only(value, value.status === "applied" ? ["status", "session", "turn", "receipt", "replayed"] : ["status", "session", "turn"])) return invalid();
  const session = parseLessonSession(value.session, sessionId), turn = parseLessonTeachingTurn(value.turn, sessionId, turnId);
  if (value.status === "stale") {
    // Reset prevents a new delivery, but must not erase a historical delivered fact.
    if (!["discarded", "delivered"].includes(turn.disposition) || (turn.deliveredSessionVersion !== null && session.version < turn.deliveredSessionVersion)) return invalid();
    return { status: "stale", session, turn };
  }
  const r = value.receipt;
  if (!object(r) || !only(r, ["clientRequestId", "action", "sessionVersion", "appliedAt"]) || !isCourseId(r.clientRequestId) || r.action !== "request_help" || !version(r.sessionVersion) || !instant(r.appliedAt) || typeof value.replayed !== "boolean" ||
      turn.disposition !== "delivered" || turn.deliveredSessionVersion !== r.sessionVersion || session.version < r.sessionVersion) return invalid();
  if (session.version === r.sessionVersion && (session.currentStep?.id !== turn.stepId || (turn.deliveryId !== null && session.delivery?.deliveryId !== turn.deliveryId))) return invalid();
  return { status: "applied", session, turn, receipt: { clientRequestId: r.clientRequestId, action: "request_help", sessionVersion: r.sessionVersion, appliedAt: r.appliedAt }, replayed: value.replayed };
}
export function createLessonTeachingApi(request: Request, studySetId: string, sessionId: string) {
  const session = id(sessionId), base = `/v1/study/sets/${id(studySetId)}/lesson-sessions/${session}/teaching-turns`;
  async function send(path: string, options: RequestOptions) { throwIfAborted(options.signal); const result = await request<unknown>(path, options); throwIfAborted(options.signal); return result; }
  function parseTurn(value: unknown, turnId?: string, replay = false) {
    if (!object(value) || !only(value, replay ? ["turn", "replayed"] : ["turn"]) || (replay && typeof value.replayed !== "boolean")) return invalid();
    return { turn: parseLessonTeachingTurn(value.turn, session, turnId) };
  }
  return {
    async list(signal?: AbortSignal) {
      const value = await send(base, { signal });
      if (!object(value) || !only(value, ["enabled", "items"]) || typeof value.enabled !== "boolean" || !Array.isArray(value.items) || value.items.length > 100) return invalid();
      const items = value.items.map((turn) => parseLessonTeachingTurn(turn, session));
      if (new Set(items.map((turn) => turn.id)).size !== items.length) return invalid();
      return { enabled: value.enabled, items };
    },
    async create(raw: TeachingRequest, signal?: AbortSignal) { return parseTurn(await send(base, { method: "POST", body: input(raw), signal }), undefined, true); },
    async load(turnId: string, signal?: AbortSignal) { const key = id(turnId); return parseTurn(await send(`${base}/${key}`, { signal }), key); },
    async cancel(turnId: string, signal?: AbortSignal) { const key = id(turnId); return parseTurn(await send(`${base}/${key}/cancel`, { method: "POST", body: {}, signal }), key); },
    async retry(turnId: string, clientRequestId: string, signal?: AbortSignal) { const key = id(turnId); return parseTurn(await send(`${base}/${key}/retry`, { method: "POST", body: { clientRequestId: id(clientRequestId) }, signal }), key, true); },
    async apply(turnId: string, raw: TeachingRequest, signal?: AbortSignal) { const key = id(turnId); return parseTeachingApplyResult(await send(`${base}/${key}/apply`, { method: "POST", body: input(raw), signal }), session, key); },
  };
}
