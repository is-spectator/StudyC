import { appStorage } from "../lib/account-storage.ts";
import { isCourseId } from "./reviewed-course-api.ts";
import { validCreatePreparation, validPreparationAction, type CreatePreparationInput, type PreparationActionInput } from "./preparation-api.ts";
import { validChildLessonChoice, type AdultAvailability, type ChildLessonChoice, type PreparationSettingsDraft } from "./preparation-settings.ts";

export type PreparationIntent = { schema: 1; setId: string; preparationId: null; kind: "create"; input: CreatePreparationInput } |
  { schema: 1; setId: string; preparationId: string; kind: "diagnostic" | "build"; input: PreparationActionInput };
export type AdaptiveStartInput = { clientRequestId: string; expectedCourseVersion: 1; adultAvailability?: AdultAvailability; childChoice?: ChildLessonChoice };
export type LessonSetupContext = { schema: 1; setId: string; courseId: string; preparationId: string; adultRequired: boolean; childChoice: ChildLessonChoice };
const intentKey = (set: string, prep: string | null) => `sf-k12:preparation-intent:${set}:${prep ?? "create"}`;
const draftKey = (set: string) => `sf-k12:preparation-settings:${set}`;
const setupKey = (set: string, course: string) => `sf-k12:lesson-setup:${set}:${course}`;
const startKey = (set: string, course: string) => `sf-k12:adaptive-lesson-start:${set}:${course}`;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function read(key: string): unknown { try { return JSON.parse(appStorage.getItem(key) ?? "null"); } catch { return null; } }
function save(key: string, value: unknown): boolean { try { const raw = JSON.stringify(value); appStorage.setItem(key, raw); return appStorage.getItem(key) === raw; } catch { return false; } }
export function readPreparationIntent(setId: string, preparationId: string | null): PreparationIntent | null {
  const v = read(intentKey(setId, preparationId));
  if (!isCourseId(setId) || preparationId !== null && !isCourseId(preparationId) || !object(v) || Object.keys(v).length !== 5 || v.schema !== 1 || v.setId !== setId || v.preparationId !== preparationId) return null;
  if (v.kind === "create" ? preparationId !== null || !validCreatePreparation(v.input) : !["diagnostic", "build"].includes(String(v.kind)) || preparationId === null || !validPreparationAction(v.input)) return null;
  return structuredClone(v) as PreparationIntent;
}
export function savePreparationIntent(value: PreparationIntent): boolean {
  if (!isCourseId(value.setId) || !(value.kind === "create" ? value.preparationId === null && validCreatePreparation(value.input) : isCourseId(value.preparationId) && validPreparationAction(value.input))) return false;
  const existing = readPreparationIntent(value.setId, value.preparationId);
  if (existing && JSON.stringify(existing) !== JSON.stringify(value)) return false;
  return save(intentKey(value.setId, value.preparationId), value);
}
export function clearPreparationIntent(value: PreparationIntent) {
  try { const current = readPreparationIntent(value.setId, value.preparationId); if (current?.kind === value.kind && current.input.clientRequestId === value.input.clientRequestId) appStorage.removeItem(intentKey(value.setId, value.preparationId)); } catch { /* An uncleared intent can safely reconcile the original request. */ }
}
function validSettingsDraft(v: unknown): v is PreparationSettingsDraft {
  return object(v) && Object.keys(v).length === 5 && typeof v.sessionMinutes === "string" && v.sessionMinutes.length <= 8 && /^[\d.]*$/.test(v.sessionMinutes) &&
    ["", "present", "start_only", "none"].includes(String(v.adultAvailability)) && ["take", "skip"].includes(String(v.diagnosticMode)) && ["try_first", "show_first", "unspecified"].includes(String(v.presentationPreference)) && ["point", "written", "unspecified"].includes(String(v.expressionPreference));
}
export function readPreparationSettings(setId: string): PreparationSettingsDraft | null { const v = read(draftKey(setId)); return isCourseId(setId) && object(v) && v.schema === 1 && v.setId === setId && validSettingsDraft(v.draft) ? structuredClone(v.draft) : null; }
export function savePreparationSettings(setId: string, draft: PreparationSettingsDraft): boolean { return isCourseId(setId) && validSettingsDraft(draft) && save(draftKey(setId), { schema: 1, setId, draft }); }
export function saveLessonSetupContext(value: LessonSetupContext): boolean { return value.schema === 1 && isCourseId(value.setId) && isCourseId(value.courseId) && isCourseId(value.preparationId) && typeof value.adultRequired === "boolean" && validChildLessonChoice(value.childChoice) && save(setupKey(value.setId, value.courseId), value); }
export function readLessonSetupContext(setId: string, courseId: string): LessonSetupContext | null { const v = read(setupKey(setId, courseId)); return object(v) && Object.keys(v).length === 6 && v.schema === 1 && v.setId === setId && v.courseId === courseId && isCourseId(v.preparationId) && typeof v.adultRequired === "boolean" && validChildLessonChoice(v.childChoice) ? structuredClone(v) as LessonSetupContext : null; }
export function validAdaptiveStart(v: unknown): v is AdaptiveStartInput {
  return object(v) && Object.keys(v).every((key) => ["clientRequestId", "expectedCourseVersion", "adultAvailability", "childChoice"].includes(key)) && isCourseId(v.clientRequestId) && v.expectedCourseVersion === 1 &&
    (v.adultAvailability === undefined || ["present", "start_only", "none"].includes(String(v.adultAvailability))) && (v.childChoice === undefined || validChildLessonChoice(v.childChoice));
}
export function readAdaptiveStart(setId: string, courseId: string): AdaptiveStartInput | null { const v = read(startKey(setId, courseId)); return isCourseId(setId) && isCourseId(courseId) && object(v) && v.schema === 1 && v.setId === setId && v.courseId === courseId && validAdaptiveStart(v.input) ? structuredClone(v.input) : null; }
export function saveAdaptiveStart(setId: string, courseId: string, input: AdaptiveStartInput): boolean {
  if (!isCourseId(setId) || !isCourseId(courseId) || !validAdaptiveStart(input)) return false;
  const existing = readAdaptiveStart(setId, courseId); if (existing && JSON.stringify(existing) !== JSON.stringify(input)) return false;
  return save(startKey(setId, courseId), { schema: 1, setId, courseId, input });
}
export function clearAdaptiveStart(setId: string, courseId: string, input: AdaptiveStartInput) { try { if (readAdaptiveStart(setId, courseId)?.clientRequestId === input.clientRequestId) appStorage.removeItem(startKey(setId, courseId)); } catch { /* The original start remains safe to reconcile. */ } }
