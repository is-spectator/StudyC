import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { createCourseMarketApi, isClassroomId, isMarketCourseId, parseMarketCourse, validClassroomStart, type ClassroomStart, type MarketCourse, type MarketCourseDetail } from "./course-market-api.ts";
import { parseReviewedMarketCourse, validReviewedMarketSource, type ReviewedMarketCourse, type ReviewedMarketSource } from "./reviewed-market-contract.ts";
import { parseReviewedResult } from "./reviewed-classroom-api.ts";

export type CatalogCourse = { runtime: "legacy"; course: MarketCourse } | { runtime: "reviewed_market"; course: ReviewedMarketCourse };
export type CatalogDetail = { runtime: "legacy"; course: MarketCourseDetail } | { runtime: "reviewed_market"; course: ReviewedMarketCourse };
export interface CatalogSession {
  runtime: "legacy" | "reviewed_market"; id: string; courseId: string; courseVersion: number; title: string;
  status: "active" | "paused" | "completed"; stepIndex: number; stepCount: number; updatedAt: string; createdAt: string; completedAt: string | null;
}
export type ReviewedMarketStart = { clientRequestId: string; source: ReviewedMarketSource };
export type CatalogStart = { runtime: "legacy"; input: ClassroomStart } | { runtime: "reviewed_market"; input: ReviewedMarketStart };
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, fields: string[]) => Object.keys(v).length === fields.length && fields.every(f => Object.hasOwn(v, f));
const num = (v: unknown, min = 0, max = 2147483646): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 2000;
const id = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{0,79}$/.test(v);
const date = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
function invalid(): never { throw new AuthApiError("invalid_response", "课程目录暂时没有完整读到，请重新读取。"); }
export function parseCatalogCourse(v: unknown): CatalogCourse {
  if (!obj(v) || !keys(v, ["runtime", "course"])) return invalid();
  if (v.runtime === "legacy") return { runtime: v.runtime, course: parseMarketCourse(v.course) as MarketCourse };
  if (v.runtime === "reviewed_market") {
    try { return { runtime: v.runtime, course: parseReviewedMarketCourse(v.course) }; } catch { return invalid(); }
  }
  return invalid();
}
export function parseCatalogSession(v: unknown): CatalogSession {
  if (!obj(v) || !keys(v, ["runtime", "id", "courseId", "courseVersion", "title", "status", "stepIndex", "stepCount", "updatedAt", "createdAt", "completedAt"]) ||
    !["legacy", "reviewed_market"].includes(String(v.runtime)) || !isClassroomId(v.id) || !id(v.courseId) || !num(v.courseVersion, 1) || !text(v.title) || !["active", "paused", "completed"].includes(String(v.status)) ||
    !num(v.stepCount, 1, 30) || !num(v.stepIndex, 0, v.stepCount) || !date(v.updatedAt) || !date(v.createdAt) || !(v.completedAt === null || date(v.completedAt)) ||
    (v.status === "completed") !== (v.stepIndex === v.stepCount) || (v.status === "completed") !== (v.completedAt !== null)) return invalid();
  if (v.runtime === "legacy" && !isMarketCourseId(v.courseId) && !(v.courseId.startsWith("material-") && isClassroomId(v.courseId.slice(9)))) return invalid();
  return structuredClone(v) as unknown as CatalogSession;
}
export function validCatalogStart(v: unknown): v is CatalogStart {
  if (!obj(v) || !keys(v, ["runtime", "input"])) return false;
  if (v.runtime === "legacy") return validClassroomStart(v.input);
  return v.runtime === "reviewed_market" && obj(v.input) && keys(v.input, ["clientRequestId", "source"]) && isClassroomId(v.input.clientRequestId) && validReviewedMarketSource(v.input.source);
}
export const catalogStartCourseId = (v: CatalogStart) => v.runtime === "legacy" ? v.input.courseId : v.input.source.courseId;
function items(v: unknown, max: number): unknown[] {
  if (!obj(v) || !keys(v, ["items"]) || !Array.isArray(v.items) || v.items.length > max) return invalid();
  return v.items;
}
export function createCourseCatalogApi(request: Request) {
  const legacy = createCourseMarketApi(request);
  async function call(path: string, options: RequestOptions = {}) { throwIfAborted(options.signal); const value = await request<unknown>(`/v1/study${path}`, options); throwIfAborted(options.signal); return value; }
  return {
    async list(signal?: AbortSignal) {
      const courses = items(await call("/course-market?runtime=all", { signal }), 30).map(parseCatalogCourse);
      if (new Set(courses.map(c => c.course.id)).size !== courses.length) return invalid();
      return courses.sort((a, b) => Number(b.runtime === "reviewed_market") - Number(a.runtime === "reviewed_market"));
    },
    async detail(courseId: string, signal?: AbortSignal): Promise<CatalogDetail> {
      if (!id(courseId)) throw new AuthApiError("invalid_request", "课程地址无效，请从市场重新选择。");
      if (isMarketCourseId(courseId)) return { runtime: "legacy", course: await legacy.detail(courseId, signal) };
      const course = parseCatalogCourse(await call(`/course-market/${courseId}`, { signal }));
      if (course.runtime !== "reviewed_market" || course.course.id !== courseId) return invalid();
      return course;
    },
    async sessions(signal?: AbortSignal) {
      const sessions = items(await call("/classroom-sessions?runtime=all", { signal }), 100).map(parseCatalogSession);
      if (new Set(sessions.map(s => s.id)).size !== sessions.length) return invalid();
      return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    },
    async start(start: CatalogStart, signal?: AbortSignal) {
      if (!validCatalogStart(start)) throw new AuthApiError("invalid_request", "开课请求无效，请重新选择课程。");
      if (start.runtime === "legacy") return legacy.start(start.input, signal);
      const result = parseReviewedResult(await call("/classroom-sessions", { method: "POST", body: structuredClone(start.input), signal }));
      const sameSource = Object.entries(start.input.source).every(([key, value]) => result.session.source[key as keyof ReviewedMarketSource] === value);
      // A newer release must not replace an already-active child's frozen course.
      // That resumed course may finish before a lost-response receipt is retried.
      if (typeof result.replayed !== "boolean" || result.receipt.action !== "start" || result.receipt.clientRequestId !== start.input.clientRequestId || result.session.courseId !== start.input.source.courseId ||
        !sameSource && !result.replayed) return invalid();
      return result;
    },
  };
}
