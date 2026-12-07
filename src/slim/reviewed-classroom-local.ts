import { appStorage } from "../lib/account-storage.ts";
import { isClassroomId } from "./course-market-api.ts";
import { validReviewedAction, validReviewedDraft, type ReviewedAction, type ReviewedDraft, type ReviewedSession } from "./reviewed-classroom-api.ts";
const root = "sf-k12:reviewed-classroom:v1:";
export function sameDraft(a: ReviewedDraft | null, b: ReviewedDraft | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "reference_choice" && b.kind === a.kind) return a.choiceId === b.choiceId;
  if (a.kind === "area_fraction" && b.kind === a.kind) return a.figureId === b.figureId && a.numerator === b.numerator && a.denominator === b.denominator;
  return a.kind === "formula_fraction" && b.kind === a.kind && a.operation === b.operation && a.numerator === b.numerator && a.denominator === b.denominator;
}
function read(key: string): unknown { try { return JSON.parse(appStorage.getItem(root + key) ?? "null"); } catch { return null; } }
function save(key: string, value: unknown) { try { const json = JSON.stringify(value); appStorage.setItem(root + key, json); return appStorage.getItem(root + key) === json; } catch { return false; } }
export type LocalDraft = { stepId: string; version: number; revision: number; answer: ReviewedDraft | null; baseline: ReviewedDraft | null; edited?: boolean };
function validLocal(v: unknown): v is LocalDraft { if (!v || typeof v !== "object") return false; const d = v as LocalDraft; return (d.edited === undefined || typeof d.edited === "boolean") && typeof d.stepId === "string" && d.stepId.length <= 120 && Number.isSafeInteger(d.version) && d.version > 0 && Number.isSafeInteger(d.revision) && d.revision >= 0 && (d.answer === null || validReviewedDraft(d.answer)) && (d.baseline === null || validReviewedDraft(d.baseline)); }
export function saveReviewedDraft(session: ReviewedSession, answer: ReviewedDraft | null, edited = false) { return !!session.currentStep && save(`draft:${session.id}:${session.currentStep.id}`, { stepId: session.currentStep.id, version: session.version, revision: session.draft.revision, answer, baseline: session.draft.answer, edited }); }
export function restoreReviewedDraft(session: ReviewedSession) {
  const d = read(`draft:${session.id}:${session.currentStep?.id}`);
  if (!validLocal(d) || !session.currentStep || d.stepId !== session.currentStep.id || !d.edited && sameDraft(d.answer, d.baseline)
    || sameDraft(d.answer, session.draft.answer) && (!d.edited || session.draft.revision > d.revision)) return { answer: session.draft.answer, conflict: false, edited: false };
  return { answer: d.answer, conflict: !sameDraft(d.baseline, session.draft.answer) || d.revision !== session.draft.revision, edited: !!d.edited };
}
export function backupReviewedDraft(session: ReviewedSession, answer: ReviewedDraft | null) { return save(`backup:${session.id}`, { stepId: session.currentStep?.id ?? "ended", version: session.version, revision: session.draft.revision, answer, baseline: session.draft.answer }); }
export function readReviewedBackup(id: string): LocalDraft | null { const d = read(`backup:${id}`); return validLocal(d) ? d : null; }
export function readReviewedAction(id: string): ReviewedAction | null { const v = read(`action:${id}`); return isClassroomId(id) && validReviewedAction(v) ? v : null; }
export function saveReviewedAction(id: string, input: ReviewedAction) { const old = readReviewedAction(id); return isClassroomId(id) && validReviewedAction(input) && (!old || JSON.stringify(old) === JSON.stringify(input)) && save(`action:${id}`, input); }
export function clearReviewedAction(id: string, input: ReviewedAction) { if (readReviewedAction(id)?.clientRequestId === input.clientRequestId) appStorage.removeItem(root + `action:${id}`); }
export function draftDescription(d: ReviewedDraft | null): string {
  if (!d) return "还没有填写";
  if (d.kind === "reference_choice") return d.choiceId ? { whole: "整块地", base: "蔬菜地", outside: "未种菜的部分" }[d.choiceId] : "还没选择";
  const label = d.kind === "area_fraction" ? "图 " + (d.figureId ?? "未选") : d.operation ? { add: "相加", multiply: "相乘", divide: "相除" }[d.operation] : "未选算式";
  return `${label} · ${d.numerator || "□"}/${d.denominator || "□"}`;
}

export function otherReviewedDrafts(id: string, stepId: string | undefined): LocalDraft[] {
  return appStorage.keys().filter(k => k.startsWith(`${root}draft:${id}:`)).map(k => read(k.slice(root.length))).filter((v): v is LocalDraft => validLocal(v) && v.stepId !== stepId && (!!v.edited || !sameDraft(v.answer, v.baseline)));
}
