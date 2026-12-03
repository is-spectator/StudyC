import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { parseSegmentGraph, type SegmentGraph } from "./segment-graph.ts";
import { parseAdaptivePlan, type AdaptivePlan } from "./adaptive-plan.ts";

export type CourseSummary = {
  id: string;
  version: 1;
  learnerId: string;
  learnerCardVersion: number;
  title: string;
  templateId: "segment-counting-v1";
  sourceKind: "reviewed_template";
  status: "draft" | "confirmed";
  createdAt: string;
  confirmedAt: string | null;
  preparationId?: string;
};
export type ParentCourseStep = {
  id: string;
  title: string;
  kind: "diagnostic" | "teaching" | "practice" | "assessment" | "reflection" | "review";
  usage: "core" | "support" | "alternative" | "followup";
  questionId: string;
  contextQuestionIds: string[];
  graph: SegmentGraph | null;
  scaffold: { type: "group_table"; startLabels: string[] } | null;
  usesPreviousGraph: boolean;
  childPrompt: string;
  parentScript: string;
  reason: string;
};
export type ParentCourseView = CourseSummary & {
  preview: {
    goal: string;
    prerequisites: string[];
    estimatedMinutes: number;
    adultSupport: string[];
    steps: ParentCourseStep[];
    adaptationNote: string;
    recommendedQuestionIds: string[];
    adaptivePlan?: AdaptivePlan;
  };
};
export type CreateCourseInput = {
  clientRequestId: string;
  templateId: "segment-counting-v1";
  expectedLearnerVersion: number;
};
export type ConfirmCourseInput = { clientRequestId: string; expectedVersion: 1 };
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isCourseId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 16000): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const instant = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const questionIds = new Set(["D01", "D02", "D03", "D04", "G01", "G02", "G03", "G04", "G05", "G06", "I01", "I02", "I03", "I04", "R01", "R02"]);
const stepKinds = new Set(["diagnostic", "teaching", "practice", "assessment", "reflection", "review"]);
const stepUsages = new Set(["core", "support", "alternative", "followup"]);
function invalid(): never { throw new AuthApiError("invalid_response", "样板课程的回复不完整，请重新读取核对。"); }
function validInput(): never { throw new AuthApiError("invalid_request", "课程请求无效，请返回学习计划后重试。"); }
function id(value: unknown): string { if (!isCourseId(value)) return validInput(); return value.toLowerCase(); }

function summary(value: unknown, expectedId?: string): CourseSummary {
  if (!object(value) || !isCourseId(value.id) || (expectedId && value.id.toLowerCase() !== expectedId.toLowerCase()) ||
      value.version !== 1 || !isCourseId(value.learnerId) || !integer(value.learnerCardVersion, 1) ||
      !text(value.title, 240) || value.templateId !== "segment-counting-v1" || value.sourceKind !== "reviewed_template" ||
      !["draft", "confirmed"].includes(String(value.status)) || !instant(value.createdAt) ||
      (value.status === "draft" ? value.confirmedAt !== null : !instant(value.confirmedAt)) || (Object.hasOwn(value, "preparationId") && !isCourseId(value.preparationId))) return invalid();
  if (typeof value.confirmedAt === "string" && Date.parse(value.confirmedAt) < Date.parse(value.createdAt)) return invalid();
  return {
    id: value.id.toLowerCase(), version: 1, learnerId: value.learnerId.toLowerCase(), learnerCardVersion: value.learnerCardVersion as number,
    title: value.title, templateId: "segment-counting-v1", sourceKind: "reviewed_template", status: value.status as "draft" | "confirmed",
    createdAt: value.createdAt, confirmedAt: value.confirmedAt as string | null, ...(isCourseId(value.preparationId) ? { preparationId: value.preparationId } : {}),
  };
}
function textList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 30 || !value.every((item) => text(item))) return invalid();
  return [...value];
}
export function parseParentCourse(value: unknown, expectedId?: string): ParentCourseView {
  const base = summary(value, expectedId);
  if (!object(value) || !object(value.preview)) return invalid();
  const preview = value.preview;
  const adaptivePlan = Object.hasOwn(preview, "adaptivePlan") ? parseAdaptivePlan(preview.adaptivePlan) : undefined;
  if (!!base.preparationId !== !!adaptivePlan || adaptivePlan && adaptivePlan.learnerCardVersion !== base.learnerCardVersion) return invalid();
  if (!text(preview.goal) || !integer(preview.estimatedMinutes, 1, 180) || !text(preview.adaptationNote) ||
      !Array.isArray(preview.steps) || (adaptivePlan ? preview.steps.length !== adaptivePlan.selectedSteps.length : preview.steps.length !== 16)) return invalid();
  const ids = new Set<string>(), questions = new Set<string>();
  const steps = preview.steps.map((step): ParentCourseStep => {
    if (!object(step) || !text(step.id, 80) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(step.id) || ids.has(step.id) ||
        !text(step.title, 240) || !stepKinds.has(String(step.kind)) || !stepUsages.has(String(step.usage)) || !text(step.questionId, 20) ||
        !questionIds.has(step.questionId) || questions.has(step.questionId) ||
        !Array.isArray(step.contextQuestionIds) ||
        !text(step.childPrompt) || !text(step.parentScript) || !text(step.reason)) return invalid();
    const contexts = ["I03", "I04"].includes(step.questionId) ? ["I01", "I02"] : [];
    if (step.contextQuestionIds.length !== contexts.length || step.contextQuestionIds.some((item, index) => item !== contexts[index])) return invalid();
    const graph = parseSegmentGraph(step.graph);
    if (typeof step.usesPreviousGraph !== "boolean" || step.usesPreviousGraph !== (contexts.length > 0) || (step.usesPreviousGraph && graph !== null)) return invalid();
    if (!graph && !step.usesPreviousGraph && step.questionId !== "G05") return invalid();
    let scaffold: ParentCourseStep["scaffold"] = null;
    if (step.scaffold !== null) {
      if (!object(step.scaffold) || step.scaffold.type !== "group_table" || !graph || !Array.isArray(step.scaffold.startLabels) ||
          step.scaffold.startLabels.length === 0 || step.scaffold.startLabels.length > 11 || new Set(step.scaffold.startLabels).size !== step.scaffold.startLabels.length ||
          !step.scaffold.startLabels.every((label) => typeof label === "string" && graph.positions.some((position) => position.label === label))) return invalid();
      scaffold = { type: "group_table", startLabels: [...step.scaffold.startLabels] as string[] };
    }
    if (["G02", "G04"].includes(step.questionId) && !scaffold) return invalid();
    ids.add(step.id); questions.add(step.questionId);
    return { id: step.id, title: step.title, kind: step.kind as ParentCourseStep["kind"], usage: step.usage as ParentCourseStep["usage"], questionId: step.questionId, contextQuestionIds: [...contexts], graph, scaffold, usesPreviousGraph: step.usesPreviousGraph, childPrompt: step.childPrompt, parentScript: step.parentScript, reason: step.reason };
  });
  if (!Array.isArray(preview.recommendedQuestionIds) || preview.recommendedQuestionIds.length === 0 ||
      new Set(preview.recommendedQuestionIds).size !== preview.recommendedQuestionIds.length ||
      preview.recommendedQuestionIds.some((item) => typeof item !== "string" || !steps.some((step) => step.questionId === item && step.usage === "core")) ||
      steps.filter((step) => step.usage === "core").length !== preview.recommendedQuestionIds.length) return invalid();
  const recommended = preview.recommendedQuestionIds as string[];
  if (adaptivePlan && (adaptivePlan.selectedSteps.some((q, index) => recommended[index] !== q || steps[index]?.questionId !== q))) return invalid();
  return { ...base, preview: { goal: preview.goal, prerequisites: textList(preview.prerequisites), estimatedMinutes: preview.estimatedMinutes as number, adultSupport: textList(preview.adultSupport), adaptationNote: preview.adaptationNote, recommendedQuestionIds: [...preview.recommendedQuestionIds] as string[], steps, ...(adaptivePlan ? { adaptivePlan } : {}) } };
}

export function createReviewedCourseApi(request: Request, studySetId: string) {
  const root = `/v1/study/sets/${id(studySetId)}/courses`;
  async function call(path: string, options: RequestOptions = {}) {
    throwIfAborted(options.signal);
    const response = await request<unknown>(path, options);
    throwIfAborted(options.signal);
    return response;
  }
  function parentResponse(value: unknown, expectedId?: string): ParentCourseView {
    if (!object(value)) return invalid();
    return parseParentCourse(value.course, expectedId);
  }
  return {
    async list(signal?: AbortSignal): Promise<CourseSummary[]> {
      const value = await call(root, { signal });
      if (!object(value) || !Array.isArray(value.items) || value.items.length > 100) return invalid();
      const items = value.items.map((item) => summary(item));
      if (new Set(items.map((item) => item.id)).size !== items.length) return invalid();
      return items;
    },
    async detail(courseId: string, signal?: AbortSignal): Promise<ParentCourseView> {
      const course = id(courseId);
      return parentResponse(await call(`${root}/${course}`, { signal }), course);
    },
    async create(input: CreateCourseInput, signal?: AbortSignal): Promise<ParentCourseView> {
      if (!object(input) || Object.keys(input).length !== 3 || !isCourseId(input.clientRequestId) ||
          input.templateId !== "segment-counting-v1" || !integer(input.expectedLearnerVersion, 1)) return validInput();
      const value = await call(root, { method: "POST", body: { ...input }, signal });
      if (!object(value) || typeof value.replayed !== "boolean") return invalid();
      const course = parentResponse(value);
      if (course.learnerCardVersion !== input.expectedLearnerVersion) return invalid();
      return course;
    },
    async confirm(courseId: string, input: ConfirmCourseInput, signal?: AbortSignal): Promise<ParentCourseView> {
      const course = id(courseId);
      if (!object(input) || Object.keys(input).length !== 2 || !isCourseId(input.clientRequestId) || input.expectedVersion !== 1) return validInput();
      const value = await call(`${root}/${course}/confirm`, { method: "POST", body: { ...input }, signal });
      if (!object(value) || typeof value.replayed !== "boolean") return invalid();
      const confirmed = parentResponse(value, course);
      if (confirmed.status !== "confirmed") return invalid();
      return confirmed;
    },
  };
}
