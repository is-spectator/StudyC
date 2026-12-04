import { appStorage } from "../lib/account-storage.ts";
import { isClassroomId } from "./course-market-api.ts";
import { validCourseAiQuestion, validCourseAiRetry, type CourseAiQuestion, type CourseAiRetry } from "./course-ai-api.ts";

export type CourseAiIntent = { schema: 1; sessionId: string } & ({ kind: "create"; input: CourseAiQuestion } | { kind: "retry"; turnId: string; input: CourseAiRetry } | { kind: "apply" | "cancel"; turnId: string });
const root = "sf-k12:course-ai:v1:", intentKey = (sessionId: string) => `${root}pending:${sessionId}`, draftKey = (sessionId: string, stepId: string) => `${root}question:${sessionId}:${stepId}`;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, list: string[]) => Object.keys(v).length === list.length && list.every(k => Object.hasOwn(v, k));
const read = (key: string): unknown => { try { return JSON.parse(appStorage.getItem(key) ?? "null"); } catch { return null; } };
function save(key: string, value: unknown): boolean { try { const raw = JSON.stringify(value); appStorage.setItem(key, raw); return appStorage.getItem(key) === raw; } catch { return false; } }
export function validCourseAiIntent(v: unknown): v is CourseAiIntent {
  if (!object(v) || v.schema !== 1 || !isClassroomId(v.sessionId)) return false;
  if (v.kind === "create") return keys(v, ["schema", "sessionId", "kind", "input"]) && validCourseAiQuestion(v.input);
  if (v.kind === "retry") return keys(v, ["schema", "sessionId", "kind", "turnId", "input"]) && isClassroomId(v.turnId) && validCourseAiRetry(v.input);
  return (v.kind === "apply" || v.kind === "cancel") && keys(v, ["schema", "sessionId", "kind", "turnId"]) && isClassroomId(v.turnId);
}
export function readCourseAiIntent(sessionId: string): CourseAiIntent | null { const v = read(intentKey(sessionId)); return validCourseAiIntent(v) && v.sessionId === sessionId ? structuredClone(v) : null; }
export function saveCourseAiIntent(value: CourseAiIntent): boolean { if (!validCourseAiIntent(value)) return false; const previous = readCourseAiIntent(value.sessionId); return (!previous || JSON.stringify(previous) === JSON.stringify(value)) && save(intentKey(value.sessionId), value); }
export function clearCourseAiIntent(value: CourseAiIntent) { if (JSON.stringify(readCourseAiIntent(value.sessionId)) === JSON.stringify(value)) appStorage.removeItem(intentKey(value.sessionId)); }
export function saveCourseAiDraft(sessionId: string, stepId: string, text: string): boolean { return isClassroomId(sessionId) && typeof stepId === "string" && stepId.length > 0 && stepId.length <= 120 && typeof text === "string" && text.length <= 1000 && save(draftKey(sessionId, stepId), { schema: 1, sessionId, stepId, text }); }
export function readCourseAiDraft(sessionId: string, stepId: string): string { const v = read(draftKey(sessionId, stepId)); return object(v) && keys(v, ["schema", "sessionId", "stepId", "text"]) && v.schema === 1 && v.sessionId === sessionId && v.stepId === stepId && typeof v.text === "string" && v.text.length <= 1000 ? v.text : ""; }
export function clearCourseAiDraft(sessionId: string, stepId: string, expectedText: string) { if (readCourseAiDraft(sessionId, stepId) === expectedText) appStorage.removeItem(draftKey(sessionId, stepId)); }
export function otherCourseAiDrafts(sessionId: string, currentStepId: string): { stepId: string; text: string }[] {
  if (!isClassroomId(sessionId)) return [];
  return appStorage.keys().filter(key => key.startsWith(`${root}question:${sessionId}:`)).map(read).flatMap(v => object(v) && keys(v, ["schema", "sessionId", "stepId", "text"]) && v.schema === 1 && v.sessionId === sessionId && typeof v.stepId === "string" && v.stepId !== currentStepId && typeof v.text === "string" && v.text.length <= 1000 && v.text.trim().length > 0 ? [{ stepId: v.stepId, text: v.text }] : []);
}
