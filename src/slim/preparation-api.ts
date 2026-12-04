import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { parseAdaptivePlan, type AdaptivePlan } from "./adaptive-plan.ts";
import { parseLessonSession, type LessonReceipt, type LessonSession } from "./lesson-api.ts";
import { isCourseId, parseParentCourse, type ParentCourseView } from "./reviewed-course-api.ts";
import { validPreparationSettings, type PreparationSettings } from "./preparation-settings.ts";

export type PreparationView = {
  id: string; version: number; learnerId: string; learnerCardVersion: number;
  sourceKind: "reviewed_template"; templateId: "segment-counting-v1"; settings: PreparationSettings;
  status: "prepared" | "diagnosing" | "built"; diagnostic: { courseId: string; sessionId: string } | null;
  courseId: string | null; adaptation: AdaptivePlan | null; createdAt: string; updatedAt: string;
};
export type CreatePreparationInput = { clientRequestId: string; expectedLearnerVersion: number; settings: PreparationSettings };
export type PreparationActionInput = { clientRequestId: string; expectedVersion: number };
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const version = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= 2147483646;
const instant = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
function invalid(): never { throw new AuthApiError("invalid_response", "备课回复不完整，请重新读取核对；已填写内容仍然保留。"); }
function bad(): never { throw new AuthApiError("invalid_request", "备课请求无效，请核对孩子学习卡和当次安排。"); }
function id(v: unknown): string { if (!isCourseId(v)) return bad(); return v.toLowerCase(); }
export function validCreatePreparation(v: unknown): v is CreatePreparationInput { return object(v) && only(v, ["clientRequestId", "expectedLearnerVersion", "settings"]) && isCourseId(v.clientRequestId) && version(v.expectedLearnerVersion) && validPreparationSettings(v.settings); }
export function validPreparationAction(v: unknown): v is PreparationActionInput { return object(v) && only(v, ["clientRequestId", "expectedVersion"]) && isCourseId(v.clientRequestId) && version(v.expectedVersion); }
export function parsePreparation(v: unknown, expectedId?: string): PreparationView {
  if (!object(v) || !only(v, ["id", "version", "learnerId", "learnerCardVersion", "sourceKind", "templateId", "settings", "status", "diagnostic", "courseId", "adaptation", "createdAt", "updatedAt"]) ||
      !isCourseId(v.id) || (expectedId && v.id !== expectedId) || !version(v.version) || !isCourseId(v.learnerId) || !version(v.learnerCardVersion) || v.sourceKind !== "reviewed_template" || v.templateId !== "segment-counting-v1" || !validPreparationSettings(v.settings) ||
      !["prepared", "diagnosing", "built"].includes(String(v.status)) || !(v.courseId === null || isCourseId(v.courseId)) || !instant(v.createdAt) || !instant(v.updatedAt) || Date.parse(v.updatedAt) < Date.parse(v.createdAt)) return invalid();
  if (v.diagnostic !== null && (!object(v.diagnostic) || !only(v.diagnostic, ["courseId", "sessionId"]) || !isCourseId(v.diagnostic.courseId) || !isCourseId(v.diagnostic.sessionId))) return invalid();
  const adaptation = v.adaptation === null ? null : parseAdaptivePlan(v.adaptation);
  if ((v.status === "built" ? v.courseId === null || adaptation === null : v.courseId !== null || adaptation !== null) || (v.status === "diagnosing" && v.diagnostic === null) || adaptation && adaptation.learnerCardVersion !== v.learnerCardVersion) return invalid();
  return { ...structuredClone(v), adaptation } as PreparationView;
}
export function createPreparationApi(request: Request, setId: string) {
  const base = `/v1/study/sets/${id(setId)}/lesson-preparations`;
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const result = await request<unknown>(path, options); throwIfAborted(options.signal); return result; }
  function response(v: unknown, keys: string[], expectedId?: string) {
    if (!object(v) || !only(v, keys) || typeof v.replayed !== "boolean") return invalid();
    return { preparation: parsePreparation(v.preparation, expectedId), replayed: v.replayed };
  }
  return {
    async list(signal?: AbortSignal): Promise<PreparationView[]> {
      const v = await call(base, { signal });
      if (!object(v) || !only(v, ["items"]) || !Array.isArray(v.items) || v.items.length > 100) return invalid();
      const items = v.items.map((item) => parsePreparation(item)); if (new Set(items.map((item) => item.id)).size !== items.length) return invalid(); return items;
    },
    async load(preparationId: string, signal?: AbortSignal) {
      const key = id(preparationId), v = await call(`${base}/${key}`, { signal });
      if (!object(v) || !only(v, ["preparation"])) return invalid(); return parsePreparation(v.preparation, key);
    },
    async create(raw: CreatePreparationInput, signal?: AbortSignal) {
      if (!validCreatePreparation(raw)) return bad();
      const result = response(await call(base, { method: "POST", body: structuredClone(raw), signal }), ["preparation", "replayed"]);
      if (result.preparation.learnerCardVersion !== raw.expectedLearnerVersion || (Object.keys(raw.settings) as (keyof PreparationSettings)[]).some((key) => result.preparation.settings[key] !== raw.settings[key])) return invalid();
      return result;
    },
    async diagnostic(preparationId: string, raw: PreparationActionInput, signal?: AbortSignal): Promise<{ preparation: PreparationView; session: LessonSession; receipt: LessonReceipt; replayed: boolean }> {
      if (!validPreparationAction(raw)) return bad(); const key = id(preparationId);
      const value = await call(`${base}/${key}/diagnostic`, { method: "POST", body: structuredClone(raw), signal });
      const result = response(value, ["preparation", "session", "receipt", "replayed"], key);
      if (!object(value)) return invalid();
      const session = parseLessonSession(value.session, result.preparation.diagnostic?.sessionId), r = value.receipt;
      if (!result.preparation.diagnostic || session.courseId !== result.preparation.diagnostic.courseId || !object(r) || !isCourseId(r.clientRequestId) || r.action !== "start" || !version(r.sessionVersion) || session.version < r.sessionVersion || !instant(r.appliedAt)) return invalid();
      return { ...result, session, receipt: { clientRequestId: r.clientRequestId, action: "start", sessionVersion: r.sessionVersion, appliedAt: r.appliedAt } };
    },
    async build(preparationId: string, raw: PreparationActionInput, signal?: AbortSignal): Promise<{ preparation: PreparationView; course: ParentCourseView; replayed: boolean }> {
      if (!validPreparationAction(raw)) return bad(); const key = id(preparationId);
      const value = await call(`${base}/${key}/build`, { method: "POST", body: structuredClone(raw), signal });
      const result = response(value, ["preparation", "course", "replayed"], key);
      if (!object(value) || !result.preparation.courseId) return invalid();
      const course = parseParentCourse(value.course, result.preparation.courseId);
      if (course.learnerId !== result.preparation.learnerId || course.learnerCardVersion !== result.preparation.learnerCardVersion) return invalid();
      return { ...result, course };
    },
  };
}
