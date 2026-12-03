import { appStorage } from "../lib/account-storage.ts";
import { isClassroomId, isMarketCourseId, validClassroomAction, validClassroomStart, validCourseAnswer, type ClassroomAction, type ClassroomSession, type ClassroomStart, type ClassroomUnansweredAnswer, type CourseAnswer } from "./course-market-api.ts";

const root = "sf-k12:course-market:v1:";
const read = (key: string): unknown => { try { return JSON.parse(appStorage.getItem(key) ?? "null"); } catch { return null; } };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function save(key: string, value: unknown): boolean { try { const raw = JSON.stringify(value); appStorage.setItem(key, raw); return appStorage.getItem(key) === raw; } catch { return false; } }
export const answerEqual = (a: CourseAnswer | null, b: CourseAnswer | null) => JSON.stringify(a) === JSON.stringify(b);
export type ClassroomDraft = { schema: 1; sessionId: string; stepId: string; baseVersion: number; answer: CourseAnswer | null; baseline: CourseAnswer | null; dirty: boolean; updatedAt: string };
export function classroomDraftKey(sessionId: string, stepId: string) { return `${root}draft:${sessionId}:${stepId}`; }
function validDraft(v: unknown): v is ClassroomDraft { return object(v) && v.schema === 1 && isClassroomId(v.sessionId) && typeof v.stepId === "string" && v.stepId.length > 0 && v.stepId.length <= 120 && Number.isSafeInteger(v.baseVersion) && Number(v.baseVersion) > 0 && (v.answer === null || validCourseAnswer(v.answer)) && (v.baseline === null || validCourseAnswer(v.baseline)) && typeof v.dirty === "boolean" && v.dirty === !answerEqual(v.answer as CourseAnswer | null, v.baseline as CourseAnswer | null) && typeof v.updatedAt === "string" && Number.isFinite(Date.parse(v.updatedAt)); }
export function readClassroomDraft(sessionId: string, stepId: string): ClassroomDraft | null { const v = read(classroomDraftKey(sessionId, stepId)); return validDraft(v) && v.sessionId === sessionId && v.stepId === stepId ? structuredClone(v) : null; }
export function saveClassroomDraft(sessionId: string, stepId: string, baseVersion: number, answer: CourseAnswer | null, baseline: CourseAnswer | null): boolean { const v: ClassroomDraft = { schema: 1, sessionId, stepId, baseVersion, answer, baseline, dirty: !answerEqual(answer, baseline), updatedAt: new Date().toISOString() }; return validDraft(v) && save(classroomDraftKey(sessionId, stepId), v); }
export function otherClassroomDrafts(sessionId: string, currentStepId: string | null): ClassroomDraft[] { return appStorage.keys().filter(k => k.startsWith(`${root}draft:${sessionId}:`)).map(read).filter((v): v is ClassroomDraft => validDraft(v) && v.sessionId === sessionId && v.stepId !== currentStepId && v.dirty).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
export function restoredClassroomDraft(session: ClassroomSession): { answer: CourseAnswer | null; conflict: boolean } {
  if (!session.currentStep) return { answer: null, conflict: false };
  const local = readClassroomDraft(session.id, session.currentStep.id);
  if (!local || !local.dirty || answerEqual(local.answer, session.draft)) return { answer: session.draft, conflict: false };
  return { answer: local.answer, conflict: local.baseVersion !== session.version && !answerEqual(local.baseline, session.draft) };
}
const startKey = (courseId: string) => `${root}start:${courseId}`;
export function readMarketStart(courseId: string): ClassroomStart | null { const v = read(startKey(courseId)); return isMarketCourseId(courseId) && validClassroomStart(v) && v.courseId === courseId ? structuredClone(v) : null; }
export function saveMarketStart(input: ClassroomStart): boolean { if (!validClassroomStart(input)) return false; const old = readMarketStart(input.courseId); return (!old || JSON.stringify(old) === JSON.stringify(input)) && save(startKey(input.courseId), input); }
export function clearMarketStart(input: ClassroomStart) { if (readMarketStart(input.courseId)?.clientRequestId === input.clientRequestId) appStorage.removeItem(startKey(input.courseId)); }
const actionKey = (sessionId: string) => `${root}action:${sessionId}`;
export function readClassroomAction(sessionId: string): ClassroomAction | null { const v = read(actionKey(sessionId)); return isClassroomId(sessionId) && validClassroomAction(v) ? structuredClone(v) : null; }
export function saveClassroomAction(sessionId: string, input: ClassroomAction): boolean { if (!isClassroomId(sessionId) || !validClassroomAction(input)) return false; const old = readClassroomAction(sessionId); return (!old || JSON.stringify(old) === JSON.stringify(input)) && save(actionKey(sessionId), input); }
export function clearClassroomAction(sessionId: string, input: ClassroomAction) { if (readClassroomAction(sessionId)?.clientRequestId === input.clientRequestId) appStorage.removeItem(actionKey(sessionId)); }
const backupKey = (sessionId: string) => `${root}backup:${sessionId}`;
export function backupClassroomDraft(sessionId: string, stepId: string, answer: CourseAnswer | null): boolean { if (!isClassroomId(sessionId) || !stepId || !(answer === null || validCourseAnswer(answer))) return false; return save(backupKey(sessionId), { sessionId, stepId, answer, savedAt: new Date().toISOString() }); }
export function readClassroomBackup(sessionId: string): { stepId: string; answer: CourseAnswer | null; savedAt: string } | null { const v = read(backupKey(sessionId)); return object(v) && v.sessionId === sessionId && typeof v.stepId === "string" && (v.answer === null || validCourseAnswer(v.answer)) && typeof v.savedAt === "string" ? { stepId: v.stepId, answer: v.answer as CourseAnswer | null, savedAt: v.savedAt } : null; }
export function answerDescription(answer: CourseAnswer | ClassroomUnansweredAnswer | null): string {
  if (!answer) return "还没有填写";
  if (Object.keys(answer).length === 0) return "未填写";
  if (answer.kind === "choice") return `选择：${answer.choiceId}`;
  if (answer.kind === "number") return `填写：${answer.value}`;
  if (answer.kind === "allocation") return `左边 ${answer.left}，右边 ${answer.right}`;
  return answer.objectIds.length ? `点选：${answer.objectIds.join("、")}` : "没有选中物品";
}
