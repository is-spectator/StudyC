import { isCourseId } from "./reviewed-course-api.ts";

export type LessonSelection = { kind: "none" } | { kind: "invalid" } | { kind: "setup"; courseId: string } | { kind: "session"; sessionId: string; view: "classroom" | "record" };
export function lessonSelection(path: string, expectedSetId?: string): LessonSelection {
  const query = new URLSearchParams(path.split("?")[1]?.split("#")[0] ?? "");
  if (!query.has("lessonSession") && !query.has("lessonSetup")) return { kind: "none" };
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f]/.test(path)) return { kind: "invalid" };
  const parts = path.split("?")[0].replace(/\/+$/, "").split("/");
  const sessions = query.getAll("lessonSession"), views = query.getAll("lessonView"), setups = query.getAll("lessonSetup");
  if (parts.length !== 5 || parts[1] !== "platform" || parts[2] !== "studyset" || !isCourseId(parts[3]) || parts[4] !== "study-plan" ||
      (expectedSetId !== undefined && parts[3].toLowerCase() !== expectedSetId.toLowerCase()) ||
      ["reviewedCourse", "planId", "slimJob", "preparation"].some((key) => query.has(key))) return { kind: "invalid" };
  if (setups.length) return setups.length === 1 && isCourseId(setups[0]) && sessions.length === 0 && views.length === 0 ? { kind: "setup", courseId: setups[0].toLowerCase() } : { kind: "invalid" };
  if (sessions.length !== 1 || !isCourseId(sessions[0]) || views.length > 1 || (views.length === 1 && views[0] !== "record")) return { kind: "invalid" };
  return { kind: "session", sessionId: sessions[0].toLowerCase(), view: views.length ? "record" : "classroom" };
}
export function lessonSetupPath(setId: string, courseId: string) {
  if (!isCourseId(setId) || !isCourseId(courseId)) throw new TypeError("课堂交接链接标识无效。");
  return `/platform/studyset/${setId.toLowerCase()}/study-plan?lessonSetup=${courseId.toLowerCase()}`;
}
export function lessonPath(setId: string, sessionId: string, view: "classroom" | "record" = "classroom") {
  if (!isCourseId(setId) || !isCourseId(sessionId)) throw new TypeError("课堂链接标识无效。");
  return `/platform/studyset/${setId.toLowerCase()}/study-plan?lessonSession=${sessionId.toLowerCase()}${view === "record" ? "&lessonView=record" : ""}`;
}
