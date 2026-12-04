import { z } from "zod";
import { evaluateSegmentAttempt, type SegmentGraph } from "./segment-counting.js";
import type { LessonChecks, LessonDraft } from "./lesson-session-contracts.js";
import type { SegmentResponseKind } from "./segment-lesson-pack.js";
const id = z.string().min(1).max(32).regex(/^[\p{L}\p{N}_-]+$/u);
const selection = z.object({ from: id, to: id }).strict();
export const lessonDraftSchema = z.object({
  pairs: z.array(selection).max(300),
  pairEvents: z.array(selection.extend({ kind: z.enum(["add", "remove"]) })).max(1000),
  total: z.number().int().nonnegative().max(10000).nullable(),
  text: z.string().transform((v) => v.replace(/\r\n/g, "\n")).pipe(z.string().max(4000).refine((v) => !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v))),
  endpointIds: z.array(id).max(12), betweenIds: z.array(id).max(12),
  choice: z.enum(["same", "different"]).nullable(),
  groupCounts: z.array(z.object({ startId: id, count: z.number().int().nonnegative().max(10000).nullable() }).strict()).max(12),
  adultHelp: z.enum(["none", "access_only", "math_hint", "answer", "unknown"]),
}).strict();
export function assessLessonAnswer(questionId: string, kind: SegmentResponseKind, graph: SegmentGraph | null, answer: LessonDraft): { checks: LessonChecks; analysis: unknown } {
  if (kind === "explanation") {
    // The current classroom accepts typed/faithfully transcribed words, selected
    // endpoint pairs and their add/remove trace as ways to leave an explanation.
    // "Recorded" only acknowledges this expression; it never means that the
    // reasoning, coverage or understanding has been judged correct. A numerical
    // total or unrelated answer fields alone do not show an explanation.
    const expressed = answer.text.trim().length > 0 || answer.pairs.length > 0 || answer.pairEvents.length > 0;
    return { checks: { explanation: expressed ? "recorded" : "unobserved" }, analysis: null };
  }
  if (kind === "endpoints") {
    const ends = questionId === "D02" ? ["E", "G"] : ["A", "C"];
    const middle = questionId === "D02" ? "F" : "B";
    return { checks: {
      endpoints: !answer.endpointIds.length ? "unobserved" : answer.endpointIds.length === 2 && ends.every((p) => answer.endpointIds.includes(p)) ? "correct" : "incorrect",
      between: !answer.betweenIds.length ? "unobserved" : answer.betweenIds.length === 1 && answer.betweenIds[0] === middle ? "correct" : "incorrect",
    }, analysis: null };
  }
  if (kind === "same_segment") return { checks: { sameSegment: answer.choice === null ? "unobserved" : answer.choice === "same" ? "correct" : "incorrect" }, analysis: null };
  if (kind === "sum_check") return { checks: { total: answer.total === null ? "unobserved" : answer.total === 55 ? "correct" : "incorrect", explanation: answer.text.trim() ? "recorded" : "unobserved" }, analysis: null };
  if (!graph) throw Error("lesson_graph_missing");
  const analysis = evaluateSegmentAttempt(graph, {
    ...(answer.pairs.length || answer.pairEvents.length ? { pairs: answer.pairs } : {}),
    ...(answer.total !== null ? { total: answer.total } : {}),
    ...(answer.groupCounts.length && answer.groupCounts.every((g) => g.count !== null) ? { groupCounts: answer.groupCounts as { startId: string; count: number }[] } : {}),
  });
  return { checks: { coverage: analysis.coverage, deduplication: analysis.deduplication, validity: analysis.validity, groups: analysis.groups.status, total: analysis.total.status, addition: analysis.addition.status, explanation: answer.text.trim() ? "recorded" : "unobserved" }, analysis };
}
