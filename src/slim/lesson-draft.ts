import type { CurrentLessonStep, LessonDraft, LessonSession } from "./lesson-api.ts";

export function emptyLessonDraft(): LessonDraft {
  return { pairs: [], pairEvents: [], total: null, text: "", endpointIds: [], betweenIds: [], choice: null, groupCounts: [], adultHelp: "unknown" };
}
export function initialLessonDraft(session: LessonSession): LessonDraft {
  if (session.draft) return structuredClone(session.draft);
  const previous = session.attempts.filter((attempt) => attempt.questionId === session.currentStep?.questionId).at(-1);
  if (previous) return structuredClone(previous.response);
  return draftForStep(session.currentStep);
}
export function draftForStep(step: CurrentLessonStep | null): LessonDraft {
  const draft = emptyLessonDraft();
  const graph = step?.graph ?? step?.context?.step.graph;
  if (step?.scaffold && graph) draft.groupCounts = step.scaffold.startLabels.map((label) => ({ startId: graph.positions.find((position) => position.label === label)!.id, count: null }));
  return draft;
}
export function addLessonPair(draft: LessonDraft, from: string, to: string): LessonDraft {
  return { ...draft, pairs: [...draft.pairs, { from, to }], pairEvents: [...draft.pairEvents, { kind: "add", from, to }] };
}
export function removeLessonPair(draft: LessonDraft, index: number): LessonDraft {
  const pair = draft.pairs[index];
  if (!pair) return draft;
  return { ...draft, pairs: draft.pairs.filter((_, current) => current !== index), pairEvents: [...draft.pairEvents, { kind: "remove", ...pair }] };
}
export function sameLessonDraft(left: LessonDraft, right: LessonDraft) { return JSON.stringify(left) === JSON.stringify(right); }
export function wholeAnswer(value: string): number | null {
  if (value === "") return null;
  return /^\d+$/.test(value) && Number(value) <= 10000 ? Number(value) : null;
}
