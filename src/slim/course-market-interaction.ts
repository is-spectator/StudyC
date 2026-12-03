import type { ClassroomSession, ClassroomStep, CourseAnswer, CourseVisual, VisualObject } from "./course-market-api.ts";
import { answerEqual } from "./course-market-local.ts";

export function answerFitsStep(step: ClassroomStep, answer: CourseAnswer | null): boolean {
  const task = step.interaction; if (!task || !answer || task.kind !== answer.kind) return false;
  if (task.kind === "choice" && answer.kind === "choice") return task.options.some(o => o.id === answer.choiceId);
  if (task.kind === "number" && answer.kind === "number") return Number.isInteger(answer.value) && answer.value >= task.min && answer.value <= task.max;
  if (task.kind === "allocation" && answer.kind === "allocation") return answer.left >= 0 && answer.right >= 0 && Number.isInteger(answer.left) && Number.isInteger(answer.right) && answer.left + answer.right <= task.total;
  if (task.kind === "selection" && answer.kind === "selection") return answer.objectIds.every(id => task.selectableIds.includes(id)) && new Set(answer.objectIds).size === answer.objectIds.length;
  return false;
}
export function reconcileClassroomAnswer(previous: ClassroomSession | null, next: ClassroomSession, local: CourseAnswer | null, baseline: CourseAnswer | null, receiptVersion: number) {
  const sameStep = previous?.currentStep?.id === next.currentStep?.id, dirty = !answerEqual(local, baseline);
  const preserve = sameStep && dirty;
  return { answer: preserve ? local : next.draft, conflict: preserve && receiptVersion < next.version && !answerEqual(local, next.draft) && !answerEqual(baseline, next.draft) };
}
export function courseHelpChunks(text: string): string[] { const chunks = text.split(/\n\s*\n/).filter(v => v.trim().length > 0); return chunks.length ? chunks : [text]; }

/** Partition the original inventory: a token is in exactly one visible place. */
export function allocationInventory(step: ClassroomStep, answer: CourseAnswer | null) {
  if (step.interaction?.kind !== "allocation" || !step.visual) return null;
  const objects = step.visual.groups.flatMap(group => group.objects), total = step.interaction.total;
  if (objects.length !== total || new Set(objects.map(object => object.id)).size !== total) return null;
  const usable = answer?.kind === "allocation" && Number.isInteger(answer.left) && Number.isInteger(answer.right) && answer.left >= 0 && answer.right >= 0 && answer.left + answer.right <= total;
  const left = usable ? answer.left : 0, right = usable ? answer.right : 0;
  return { total, left: objects.slice(0, left), right: objects.slice(left, left + right), tray: objects.slice(left + right), valid: !answer || usable };
}
/** Shapes need their neutral letters; quantity pictures must not print 1..N. */
export function objectAccessibleName(object: VisualObject, visualKind: CourseVisual["kind"]) {
  if (visualKind === "shapes") return object.label;
  const names: Record<VisualObject["kind"], string> = { rabbit: "小兔", bear: "小熊", apple: "苹果", pear: "梨", counter: "圆片", cube: "立体物体", cuboid: "立体物体", sphere: "立体物体", cylinder: "立体物体" };
  return names[object.kind];
}
/** Aligned slots make both a matched column and an unmatched item visible. */
export function pairedVisualRows(visual: CourseVisual) {
  if (visual.layout !== "rows" || visual.groups.length !== 2) return null;
  const columns = Math.max(...visual.groups.map(group => group.objects.length));
  return { columns, rows: visual.groups.map(group => ({ ...group, slots: Array.from({ length: columns }, (_, index) => group.objects[index] ?? null) })) };
}
/** Keep short task instructions together; paginate only substantial teaching. */
export function instructionPages(step: ClassroomStep): string[] {
  if (step.phase !== "instruction" || step.presentation.density !== "one_action") return [step.text.join("\n\n")];
  const paragraphs = step.text.flatMap(text => text.split(/\n\s*\n/)).filter(text => text.trim());
  if (paragraphs.length <= 3 && paragraphs.join("").length <= 100) return [paragraphs.join("\n\n")];
  const pages: string[] = [];
  for (let i = 0; i < paragraphs.length; i += 2) pages.push(paragraphs.slice(i, i + 2).join("\n\n"));
  return pages.length ? pages : [step.text.join("\n\n")];
}
