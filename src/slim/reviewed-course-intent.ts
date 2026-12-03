import { appStorage } from "../lib/account-storage.ts";
import { isCourseId, type CreateCourseInput, type ConfirmCourseInput } from "./reviewed-course-api.ts";

export type CourseIntent = { kind: "create"; input: CreateCourseInput } | { kind: "confirm"; courseId: string; input: ConfirmCourseInput };
const storageKey = (setId: string, courseId?: string) => `sf-k12:reviewed-course-intent:${setId}:${courseId ?? "create"}`;
export function readCourseIntent(setId: string, courseId?: string): CourseIntent | null {
  if (!isCourseId(setId) || (courseId !== undefined && !isCourseId(courseId))) return null;
  try {
    const raw = appStorage.getItem(storageKey(setId, courseId));
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (value?.schema !== 1 || !value.intent || !isCourseId(value.intent.input?.clientRequestId)) return null;
    const intent = value.intent;
    if (!courseId && intent.kind === "create" && intent.input.templateId === "segment-counting-v1" && Number.isSafeInteger(intent.input.expectedLearnerVersion) && intent.input.expectedLearnerVersion > 0) {
      return { kind: "create", input: { clientRequestId: intent.input.clientRequestId, templateId: "segment-counting-v1", expectedLearnerVersion: intent.input.expectedLearnerVersion } };
    }
    if (courseId && intent.kind === "confirm" && intent.courseId === courseId && intent.input.expectedVersion === 1) {
      return { kind: "confirm", courseId, input: { clientRequestId: intent.input.clientRequestId, expectedVersion: 1 } };
    }
  } catch { /* Storage may be blocked; the current mounted view still retains its intent. */ }
  return null;
}
export function writeCourseIntent(setId: string, intent: CourseIntent) {
  try { appStorage.setItem(storageKey(setId, intent.kind === "confirm" ? intent.courseId : undefined), JSON.stringify({ schema: 1, intent })); } catch { /* Memory retry remains available. */ }
}
export function clearCourseIntent(setId: string, courseId?: string) {
  try { appStorage.removeItem(storageKey(setId, courseId)); } catch { /* A confirmed server record can reconcile a stale intent. */ }
}
