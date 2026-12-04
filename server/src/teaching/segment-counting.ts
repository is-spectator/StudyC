import { z } from "zod";

const pointId = z.string().min(1).max(32).regex(/^[\p{L}\p{N}_-]+$/u);
export const segmentGraphSchema = z.object({
  orientation: z.enum(["horizontal", "vertical"]),
  positions: z.array(z.object({
    id: pointId,
    label: z.string().min(1).max(20).refine((v) => !/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v)),
    offset: z.number().finite().min(0).max(1),
  }).strict()).min(3).max(12),
}).strict().refine((graph) =>
  new Set(graph.positions.map((p) => p.id)).size === graph.positions.length
  && new Set(graph.positions.map((p) => p.label)).size === graph.positions.length
  && graph.positions.every((p, i) => i === 0 || p.offset > graph.positions[i - 1]!.offset),
  "标记位置和名称必须唯一，并按主线方向依次排列。",
);
export type SegmentGraph = z.infer<typeof segmentGraphSchema>;
export interface SegmentPair { from: string; to: string }
const pair = z.object({ from: pointId, to: pointId }).strict();
const attempt = z.object({
  pairs: z.array(pair).max(300).optional(),
  total: z.number().int().nonnegative().max(10000).optional(),
  groupCounts: z.array(z.object({ startId: pointId, count: z.number().int().nonnegative().max(10000) }).strict()).max(12).optional(),
}).strict();
export type SegmentAttempt = z.infer<typeof attempt>;

export function enumerateSegments(raw: SegmentGraph): SegmentPair[] {
  const graph = segmentGraphSchema.parse(raw);
  return graph.positions.flatMap((a, i) => graph.positions.slice(i + 1).map((b) => ({ from: a.id, to: b.id })));
}
/** Server-only mathematical analysis, never a student DTO or a mastery decision. */
export function evaluateSegmentAttempt(rawGraph: SegmentGraph, rawAttempt: SegmentAttempt) {
  const graph = segmentGraphSchema.parse(rawGraph);
  const input = attempt.parse(rawAttempt);
  const expected = enumerateSegments(graph);
  const indices = new Map(graph.positions.map((p, i) => [p.id, i]));
  const key = (p: SegmentPair) => JSON.stringify([p.from, p.to]);
  const seen = new Map<string, number>();
  const invalid: { index: number; reason: "same_endpoint" | "unknown_position" }[] = [];
  const duplicates: { index: number; firstIndex: number; reversed: boolean }[] = [];
  for (const [index, p] of (input.pairs ?? []).entries()) {
    const a = indices.get(p.from), b = indices.get(p.to);
    if (a === undefined || b === undefined) { invalid.push({ index, reason: "unknown_position" }); continue; }
    if (a === b) { invalid.push({ index, reason: "same_endpoint" }); continue; }
    const canonical = a < b ? p : { from: p.to, to: p.from };
    const k = key(canonical), firstIndex = seen.get(k);
    if (firstIndex !== undefined) {
      const original = input.pairs![firstIndex]!;
      duplicates.push({ index, firstIndex, reversed: p.from === original.to && p.to === original.from });
    } else seen.set(k, index);
  }
  const observed = input.pairs !== undefined;
  const missing = observed ? expected.filter((p) => !seen.has(key(p))) : [];
  const groups = graph.positions.slice(0, -1).map((p, i) => ({ startId: p.id, count: graph.positions.length - i - 1 }));
  const submittedGroups = input.groupCounts;
  // A final empty group is optional. This rule checks the explicit forward grouping,
  // not every possible valid enumeration method; pairs remain independently checked.
  const groupMap = new Map(submittedGroups?.map((g) => [g.startId, g.count]) ?? []);
  const groupsCorrect = submittedGroups !== undefined
    && groupMap.size === submittedGroups.length
    && groups.every((g) => groupMap.get(g.startId) === g.count)
    && submittedGroups.every((g) => groups.some((e) => e.startId === g.startId)
      || g.startId === graph.positions.at(-1)!.id && g.count === 0);
  const sum = submittedGroups?.reduce((n, g) => n + g.count, 0) ?? null;
  return {
    rawPairs: structuredClone(input.pairs ?? []),
    coverage: !observed ? "unobserved" as const : missing.length ? "incomplete" as const : "complete" as const,
    deduplication: !observed ? "unobserved" as const : duplicates.length ? "repeated" as const : "unique" as const,
    validity: !observed ? "unobserved" as const : invalid.length ? "invalid" as const : "valid" as const,
    uniqueCount: observed ? seen.size : null,
    missing, duplicates, invalid,
    groups: {
      status: submittedGroups === undefined ? "unobserved" as const : groupsCorrect ? "correct" as const : "incorrect" as const,
      submitted: structuredClone(submittedGroups ?? []), expected: groups,
    },
    total: { status: input.total === undefined ? "unobserved" as const : input.total === expected.length ? "correct" as const : "incorrect" as const, submitted: input.total ?? null, expected: expected.length },
    addition: { status: sum === null || input.total === undefined ? "unobserved" as const : input.total === sum ? "correct" as const : "incorrect" as const, sumOfSubmittedGroups: sum },
  };
}

export function segmentGraph(labels: string[], orientation: SegmentGraph["orientation"] = "horizontal", offsets?: number[]): SegmentGraph {
  return segmentGraphSchema.parse({ orientation, positions: labels.map((label, i) => ({ id: label, label, offset: offsets?.[i] ?? i / (labels.length - 1) })) });
}
