import { appStorage } from "../lib/account-storage.ts";
import { isCourseId } from "./reviewed-course-api.ts";
import { parseLessonDraft, type LessonAction, type LessonDraft } from "./lesson-api.ts";
import { sameLessonDraft } from "./lesson-draft.ts";

export type LocalLessonDraft = { schema: 1 | 2; sessionId: string; stepId: string; baseVersion: number; draft: LessonDraft; selectedEndpoint: string | null; baseline?: LessonDraft; dirty?: boolean };
export type PreservedLessonDraft = LocalLessonDraft & { archiveId: string; preservedAt: string };
const draftKey = (sessionId: string, stepId: string) => `sf-k12:lesson-draft:${sessionId}:${stepId}`;
const pendingKey = (sessionId: string) => `sf-k12:lesson-action:${sessionId}`;
const archivePrefix = (sessionId: string) => `sf-k12:lesson-preserved:${sessionId}:`;
function validLocalIdentity(value: LocalLessonDraft) {
  return isCourseId(value.sessionId) && /^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(value.stepId) && Number.isSafeInteger(value.baseVersion) && value.baseVersion > 0;
}
export function preserveLessonDraft(value: LocalLessonDraft): PreservedLessonDraft | null {
  if (!validLocalIdentity(value)) return null;
  try {
    const archive: PreservedLessonDraft = { ...structuredClone(value), draft: parseLessonDraft(value.draft), archiveId: crypto.randomUUID(), preservedAt: new Date().toISOString() };
    const key = `${archivePrefix(value.sessionId)}${value.stepId}:${value.baseVersion}:${archive.archiveId}`;
    const raw = JSON.stringify(archive);
    appStorage.setItem(key, raw);
    return appStorage.getItem(key) === raw ? archive : null;
  } catch { return null; }
}
export function readPreservedLessonDrafts(sessionId: string): PreservedLessonDraft[] {
  if (!isCourseId(sessionId)) return [];
  const archives: PreservedLessonDraft[] = [];
  for (const key of appStorage.keys().filter((key) => key.startsWith(archivePrefix(sessionId)))) {
    try {
      const value = JSON.parse(appStorage.getItem(key) ?? "null");
      if (!value || ![1, 2].includes(value.schema) || value.sessionId !== sessionId || !validLocalIdentity(value) || !isCourseId(value.archiveId) ||
          typeof value.preservedAt !== "string" || !Number.isFinite(Date.parse(value.preservedAt)) ||
          !(value.selectedEndpoint === null || typeof value.selectedEndpoint === "string")) continue;
      archives.push({ schema: 1, sessionId, stepId: value.stepId, baseVersion: value.baseVersion, draft: parseLessonDraft(value.draft), selectedEndpoint: value.selectedEndpoint, archiveId: value.archiveId, preservedAt: value.preservedAt });
    } catch { /* One corrupt backup must not hide other recoverable drafts. */ }
  }
  return archives.sort((left, right) => right.preservedAt.localeCompare(left.preservedAt));
}
export function readLocalLessonDraft(sessionId: string, stepId: string): LocalLessonDraft | null {
  try {
    const value = JSON.parse(appStorage.getItem(draftKey(sessionId, stepId)) ?? "null");
    if (!value || ![1, 2].includes(value.schema) || value.sessionId !== sessionId || value.stepId !== stepId || !Number.isSafeInteger(value.baseVersion) || value.baseVersion < 1 ||
        !(value.selectedEndpoint === null || typeof value.selectedEndpoint === "string")) return null;
    const result: LocalLessonDraft = { schema: value.schema, sessionId, stepId, baseVersion: value.baseVersion, draft: parseLessonDraft(value.draft), selectedEndpoint: value.selectedEndpoint };
    if (value.schema === 2) {
      try { result.baseline = parseLessonDraft(value.baseline); } catch { /* Keep the draft, but treat incomplete metadata as unknown. */ }
      if (typeof value.dirty === "boolean") result.dirty = value.dirty;
    }
    return result;
  } catch { return null; }
}
export function saveLocalLessonDraft(value: LocalLessonDraft): boolean {
  try {
    const stored = { ...value, draft: parseLessonDraft(value.draft) };
    if (value.schema === 2) {
      stored.baseline = parseLessonDraft(value.baseline);
      stored.dirty = !sameLessonDraft(stored.draft, stored.baseline) || value.selectedEndpoint !== null;
    }
    const raw = JSON.stringify(stored); appStorage.setItem(draftKey(value.sessionId, value.stepId), raw); return appStorage.getItem(draftKey(value.sessionId, value.stepId)) === raw;
  } catch { return false; }
}
export function localLessonDraftState(value: LocalLessonDraft): "clean" | "dirty" | "unknown" {
  if (value.schema !== 2 || !value.baseline || typeof value.dirty !== "boolean") return "unknown";
  const actualDirty = !sameLessonDraft(value.draft, value.baseline) || value.selectedEndpoint !== null;
  return actualDirty !== value.dirty ? "unknown" : actualDirty ? "dirty" : "clean";
}
export function resolveLessonCache(cache: LocalLessonDraft | null, serverDraft: LessonDraft, serverVersion: number) {
  if (!cache || localLessonDraftState(cache) === "clean") return { draft: structuredClone(serverDraft), selectedEndpoint: null, needsReview: false, restoredLocal: false };
  return {
    draft: structuredClone(cache.draft), selectedEndpoint: cache.selectedEndpoint,
    needsReview: cache.baseVersion !== serverVersion || !!cache.baseline && !sameLessonDraft(cache.baseline, serverDraft),
    restoredLocal: true,
  };
}
/** Recover old-step edits directly; a quota failure must not require a new write. */
export function readUnsubmittedLessonDrafts(sessionId: string, currentStepId: string | null): LocalLessonDraft[] {
  if (!isCourseId(sessionId)) return [];
  const prefix = `sf-k12:lesson-draft:${sessionId}:`;
  const archived = readPreservedLessonDrafts(sessionId);
  const drafts: LocalLessonDraft[] = [];
  for (const key of appStorage.keys().filter((key) => key.startsWith(prefix))) {
    const stepId = key.slice(prefix.length);
    if (stepId === currentStepId || !/^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(stepId)) continue;
    const cached = readLocalLessonDraft(sessionId, stepId);
    if (!cached || localLessonDraftState(cached) === "clean") continue;
    if (archived.some((archive) => archive.stepId === stepId && archive.selectedEndpoint === cached.selectedEndpoint && sameLessonDraft(archive.draft, cached.draft))) continue;
    drafts.push(cached);
  }
  return drafts.sort((left, right) => left.stepId.localeCompare(right.stepId));
}
export function clearLocalLessonDraft(sessionId: string, stepId: string) { try { appStorage.removeItem(draftKey(sessionId, stepId)); } catch { /* Keep recoverable data when storage is unavailable. */ } }
const readingKey = (sessionId: string, stepId: string, contentId: string) => `sf-k12:lesson-reading:${sessionId}:${stepId}:${contentId}`;
export function readLessonReadingPosition(sessionId: string, stepId: string, contentId: string, partCount: number): number {
  if (!isCourseId(sessionId) || !/^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(stepId) || !(contentId === "prompt" || isCourseId(contentId))) return 0;
  try { const v = JSON.parse(appStorage.getItem(readingKey(sessionId, stepId, contentId)) ?? "null"); return v?.schema === 1 && v.partCount === partCount && Number.isSafeInteger(v.index) && v.index >= 0 && v.index < partCount ? v.index : 0; } catch { return 0; }
}
export function saveLessonReadingPosition(sessionId: string, stepId: string, contentId: string, index: number, partCount: number): boolean {
  if (!isCourseId(sessionId) || !/^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(stepId) || !(contentId === "prompt" || isCourseId(contentId)) || !Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(partCount) || index >= partCount) return false;
  try { const raw = JSON.stringify({ schema: 1, partCount, index }), key = readingKey(sessionId, stepId, contentId); appStorage.setItem(key, raw); return appStorage.getItem(key) === raw; } catch { return false; }
}
export function readPendingLessonAction(sessionId: string): LessonAction | null {
  try {
    const value = JSON.parse(appStorage.getItem(pendingKey(sessionId)) ?? "null");
    if (!value || value.schema !== 1 || !isCourseId(value.action?.clientRequestId) || !Number.isSafeInteger(value.action.expectedVersion) || value.action.expectedVersion < 1 ||
        typeof value.action.stepId !== "string" || !/^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(value.action.stepId)) return null;
    const action = value.action;
    if (action.action === "submit") parseLessonDraft(action.answer);
    else if (action.action === "pause" || action.action === "skip") { if (action.draft !== null) parseLessonDraft(action.draft); }
    else if (action.action === "ack_help") { if (!isCourseId(action.deliveryId)) return null; }
    else if (action.action === "clarify_concept") { if (!["yes", "no", "unsure"].includes(action.answer) || !["none", "access_only", "math_hint", "answer", "unknown"].includes(action.adultHelp)) return null; }
    else if (!["next", "resume", "request_help"].includes(action.action)) return null;
    if (action.action === "resume" && action.adultAvailability !== undefined && !["present", "start_only", "none"].includes(action.adultAvailability)) return null;
    return structuredClone(action) as LessonAction;
  } catch { return null; }
}
export function savePendingLessonAction(sessionId: string, action: LessonAction) { try { appStorage.setItem(pendingKey(sessionId), JSON.stringify({ schema: 1, action })); } catch { /* The mounted classroom retains the immutable intent. */ } }
export function clearPendingLessonAction(sessionId: string) { try { appStorage.removeItem(pendingKey(sessionId)); } catch { /* Server receipt remains authoritative. */ } }
export function readStartLessonIntent(courseId: string): { clientRequestId: string; expectedCourseVersion: 1 } | null {
  const key = `sf-k12:lesson-start:${courseId}`;
  try {
    const value = JSON.parse(appStorage.getItem(key) ?? "null");
    if (value?.schema === 1 && isCourseId(value.clientRequestId) && value.expectedCourseVersion === 1) return { clientRequestId: value.clientRequestId, expectedCourseVersion: 1 };
  } catch { /* Keep compatibility with the two-field historical request. */ }
  return null;
}
export function startLessonIntent(courseId: string): { clientRequestId: string; expectedCourseVersion: 1 } {
  const key = `sf-k12:lesson-start:${courseId}`;
  const existing = readStartLessonIntent(courseId); if (existing) return existing;
  const input = { clientRequestId: crypto.randomUUID(), expectedCourseVersion: 1 as const };
  try { appStorage.setItem(key, JSON.stringify({ schema: 1, ...input })); } catch { /* Caller also retains this object for retries. */ }
  return input;
}
export function clearStartLessonIntent(courseId: string) { try { appStorage.removeItem(`sf-k12:lesson-start:${courseId}`); } catch { /* Replaying the same start is safe. */ } }
