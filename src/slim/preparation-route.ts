import { isCourseId } from "./reviewed-course-api.ts";

export type PreparationSelection = { kind: "none" } | { kind: "new" } | { kind: "preparation"; preparationId: string } | { kind: "invalid" };
export function preparationSelection(path: string, expectedSetId?: string): PreparationSelection {
  const query = new URLSearchParams(path.split("?")[1]?.split("#")[0] ?? "");
  if (!query.has("preparation")) return { kind: "none" };
  const parts = path.split("?")[0].replace(/\/+$/, "").split("/"), values = query.getAll("preparation");
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f]/.test(path) || parts.length !== 5 || parts[1] !== "platform" || parts[2] !== "studyset" || !isCourseId(parts[3]) || parts[4] !== "study-plan" ||
      (expectedSetId && parts[3].toLowerCase() !== expectedSetId.toLowerCase()) || values.length !== 1 ||
      ["lessonSession", "lessonSetup", "lessonView", "reviewedCourse", "planId", "slimJob"].some((key) => query.has(key))) return { kind: "invalid" };
  return values[0] === "new" ? { kind: "new" } : isCourseId(values[0]) ? { kind: "preparation", preparationId: values[0].toLowerCase() } : { kind: "invalid" };
}
export function preparationPath(setId: string, preparationId: string | "new") {
  if (!isCourseId(setId) || (preparationId !== "new" && !isCourseId(preparationId))) throw new TypeError("备课链接标识无效。");
  return `/platform/studyset/${setId.toLowerCase()}/study-plan?preparation=${preparationId.toLowerCase()}`;
}
