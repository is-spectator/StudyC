import type { CurrentLessonStep, LessonAction, LessonDraft } from "./lesson-api.ts";
import { sameLessonDraft } from "./lesson-draft.ts";

const eventLabels: Record<string, string> = {
  started: "课堂开始", start: "课堂开始",
  step_presented: "当前任务已准备",
  answer_submitted: "保存作答", submitted: "保存作答", submit: "保存作答",
  adult_help_reported: "家长报告了实际帮助",
  grading_feedback_issued: "作答反馈已发出，显示尚未确认",
  next: "进入下一步", step_advanced: "进入下一步",
  step_skipped: "暂放本步，保留已有记录", skipped: "暂放本步", skip: "暂放本步",
  pause: "暂停保存", paused: "暂停保存", resume: "恢复课堂", resumed: "恢复课堂",
  request_help: "请求帮助", help_requested: "请求帮助",
  help_issued: "帮助已发出，显示尚未确认",
  ack_help: "帮助内容已显示", help_acknowledged: "帮助内容已显示",
  completed: "本次记录结束",
};
export const lessonEventLabel = (kind: string) => eventLabels[kind] ?? "课堂记录";
export const lessonDeliveryStatus = (status: "issued" | "acknowledged") => status === "acknowledged"
  ? "这段内容已显示，并已保存显示记录。"
  : "这段内容的显示记录尚未确认；内容实际进入可见区域后，才会提交确认。";

export function hasGroupingRecord(draft: LessonDraft) {
  return draft.total !== null || draft.groupCounts.some((group) => group.count !== null);
}
export function pairEditorIsPrimary(step: Pick<CurrentLessonStep, "responseKind">) {
  return step.responseKind === "enumeration";
}

/** Resuming changes transport state, not the parent's explicit draft choice. */
export function sameStepResumeDraft(localDraft: LessonDraft, selectedEndpoint: string | null, serverDraft: LessonDraft) {
  return { draft: structuredClone(localDraft), selectedEndpoint, baseline: structuredClone(serverDraft) };
}

export function staleDraftReceiptNeedsReview(action: LessonAction, receiptVersion: number, serverVersion: number, serverDraft: LessonDraft) {
  if (serverVersion <= receiptVersion || (action.action !== "submit" && action.action !== "pause")) return false;
  const original = action.action === "submit" ? action.answer : action.draft;
  return original !== null && !sameLessonDraft(original, serverDraft);
}

/** A visible line of the actual body is required, not just a card heading. */
export function lessonBodyVisible(input: {
  visibility: string;
  hidden: boolean;
  rect: { top: number; bottom: number; left: number; right: number; width: number; height: number };
  viewportWidth: number;
  viewportHeight: number;
}) {
  const { rect } = input;
  if (input.visibility !== "visible" || input.hidden || rect.width <= 0 || rect.height <= 0) return false;
  const visibleWidth = Math.min(rect.right, input.viewportWidth) - Math.max(rect.left, 0);
  const visibleHeight = Math.min(rect.bottom, input.viewportHeight) - Math.max(rect.top, 0);
  return visibleWidth >= Math.min(24, rect.width) && visibleHeight >= Math.min(24, rect.height);
}
