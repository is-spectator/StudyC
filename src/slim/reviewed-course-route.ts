import { isCourseId } from "./reviewed-course-api.ts";

export type ReviewedCourseSelection = { kind: "list" } | { kind: "course"; courseId: string } | { kind: "invalid" };
export function reviewedCourseSelection(path: string, expectedStudySetId?: string): ReviewedCourseSelection {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f]/.test(path)) return { kind: "invalid" };
  const query = new URLSearchParams(path.split("?")[1]?.split("#")[0] ?? "");
  if (!query.has("reviewedCourse")) return { kind: "list" };
  const parts = path.split("?")[0].replace(/\/+$/, "").split("/");
  if (parts.length !== 5 || parts[1] !== "platform" || parts[2] !== "studyset" || !isCourseId(parts[3]) || parts[4] !== "study-plan" ||
      (expectedStudySetId !== undefined && parts[3].toLowerCase() !== expectedStudySetId.toLowerCase())) return { kind: "invalid" };
  const values = query.getAll("reviewedCourse");
  if (values.length !== 1 || !isCourseId(values[0]) || ["slimJob", "planId", "preparation", "lessonSession", "lessonSetup", "lessonView"].some((key) => query.has(key))) return { kind: "invalid" };
  return { kind: "course", courseId: values[0].toLowerCase() };
}
export function reviewedCoursePath(studySetId: string, courseId: string): string {
  if (!isCourseId(studySetId) || !isCourseId(courseId)) throw new TypeError("课程链接标识无效。");
  return `/platform/studyset/${studySetId.toLowerCase()}/study-plan?reviewedCourse=${courseId.toLowerCase()}`;
}
