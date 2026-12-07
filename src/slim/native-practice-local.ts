import { appStorage } from "../lib/account-storage.ts";
import { validPracticeDraft, type NativeDraft, type ReviewedSession } from "./reviewed-classroom-api.ts";
import { backupReviewedDraft, restoreReviewedDraft, sameDraft, saveReviewedDraft } from "./reviewed-classroom-local.ts";

export const activeDraft = (s: ReviewedSession) => s.practice?.draft ?? s.draft;
export const activePracticeId = (s: ReviewedSession) => s.practice?.id ?? null;
export function sameNativeDraft(a: NativeDraft | null, b: NativeDraft | null): boolean {
  if (a?.kind === "nested_fraction" || b?.kind === "nested_fraction") return a?.kind === "nested_fraction" && b?.kind === "nested_fraction" &&
    a.referenceId === b.referenceId && a.operation === b.operation && a.numerator === b.numerator && a.denominator === b.denominator;
  return sameDraft(a, b);
}
const prefix = "sf-k12:native-practice:v1:";
const key = (s: ReviewedSession, backup = false) => `${prefix}${backup ? "backup" : "draft"}:${s.id}:${s.practice!.id}`;
function save(k: string, value: unknown) { try { const json = JSON.stringify(value); appStorage.setItem(k, json); return appStorage.getItem(k) === json; } catch { return false; } }
export function saveNativeDraft(s: ReviewedSession, answer: NativeDraft | null, edited: boolean): boolean {
  if (!s.practice) return answer?.kind !== "nested_fraction" && saveReviewedDraft(s, answer, edited);
  if (answer !== null && !validPracticeDraft(answer)) return false;
  return save(key(s), { practiceId: s.practice.id, sourceStepId: s.practice.sourceStepId, version: s.version, revision: s.practice.draft.revision,
    answer, baseline: s.practice.draft.answer, edited });
}
export function restoreNativeDraft(s: ReviewedSession): { answer: NativeDraft | null; edited: boolean; conflict: boolean } {
  if (!s.practice) return restoreReviewedDraft(s);
  const fallback = { answer: s.practice.draft.answer, edited: false, conflict: false };
  try {
    const d = JSON.parse(appStorage.getItem(key(s)) ?? "null");
    if (!d || d.practiceId !== s.practice.id || d.sourceStepId !== s.practice.sourceStepId || !Number.isSafeInteger(d.revision) || d.revision < 0 ||
      !Number.isSafeInteger(d.version) || d.version < 1 || typeof d.edited !== "boolean" || !(d.answer === null || validPracticeDraft(d.answer)) || !(d.baseline === null || validPracticeDraft(d.baseline))) return fallback;
    if (!d.edited && sameNativeDraft(d.answer, d.baseline) || sameNativeDraft(d.answer, s.practice.draft.answer) && (!d.edited || s.practice.draft.revision > d.revision)) return fallback;
    return { answer: d.answer, edited: d.edited || !sameNativeDraft(d.answer, s.practice.draft.answer), conflict: d.revision !== s.practice.draft.revision || !sameNativeDraft(d.baseline, s.practice.draft.answer) };
  } catch { return fallback; }
}
export function backupNativeDraft(s: ReviewedSession, answer: NativeDraft | null): boolean {
  if (!s.practice) return answer?.kind !== "nested_fraction" && backupReviewedDraft(s, answer);
  if (answer !== null && !validPracticeDraft(answer)) return false;
  return save(key(s, true), { practiceId: s.practice.id, sourceStepId: s.practice.sourceStepId, version: s.version, revision: s.practice.draft.revision, answer });
}
