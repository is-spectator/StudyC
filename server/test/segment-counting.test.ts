import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { enumerateSegments, evaluateSegmentAttempt, segmentGraph, segmentGraphSchema } from "../src/teaching/segment-counting.js";
import { courseContentHash, coursePreview, reviewedSegmentCourse, studentStep, validateReviewedCourse } from "../src/teaching/segment-course-template.js";

describe("deterministic collinear marked-position mathematics", () => {
  it.each([[3, 3], [4, 6], [5, 10], [6, 15], [7, 21], [8, 28], [9, 36], [10, 45], [11, 55], [12, 66]])("enumerates %i positions as %i unordered pairs", (n, total) => {
    const graph = segmentGraph(Array.from({ length: n }, (_, i) => "P" + i));
    const pairs = enumerateSegments(graph);
    expect(pairs).toHaveLength(total!);
    expect(new Set(pairs.map((p) => [p.from, p.to].sort().join(":"))).size).toBe(total);
    expect(pairs.every((p) => p.from !== p.to)).toBe(true);
    expect(pairs).toContainEqual({ from: "P0", to: "P" + (n! - 1) });
  });
  it("retains raw directions and independently identifies reversed, repeated, invalid and missing pairs", () => {
    const graph = segmentGraph(["A", "B", "C"]);
    expect(enumerateSegments(graph)).toEqual([{ from: "A", to: "B" }, { from: "A", to: "C" }, { from: "B", to: "C" }]);
    const pairs = [
      { from: "B", to: "A" }, { from: "A", to: "B" }, { from: "B", to: "A" },
      { from: "A", to: "A" }, { from: "A", to: "Z" }, { from: "C", to: "B" },
    ];
    const result = evaluateSegmentAttempt(graph, { pairs, total: 3 });
    expect(result.rawPairs).toEqual(pairs);
    expect(result).toMatchObject({ coverage: "incomplete", deduplication: "repeated", validity: "invalid", uniqueCount: 2 });
    expect(result.duplicates).toEqual([{ index: 1, firstIndex: 0, reversed: true }, { index: 2, firstIndex: 0, reversed: false }]);
    expect(result.invalid).toEqual([{ index: 3, reason: "same_endpoint" }, { index: 4, reason: "unknown_position" }]);
    expect(result.missing).toEqual([{ from: "A", to: "C" }]);
    expect(result.total.status).toBe("correct");
  });
  it("preserves correct enumeration and grouping when addition is wrong", () => {
    const graph = segmentGraph(["U", "V", "W", "X", "Y", "Z"]);
    const result = evaluateSegmentAttempt(graph, {
      pairs: enumerateSegments(graph), total: 14,
      groupCounts: [{ startId: "U", count: 5 }, { startId: "V", count: 4 }, { startId: "W", count: 3 }, { startId: "X", count: 2 }, { startId: "Y", count: 1 }],
    });
    expect(result).toMatchObject({ coverage: "complete", deduplication: "unique", validity: "valid", groups: { status: "correct" }, total: { status: "incorrect", expected: 15 }, addition: { status: "incorrect", sumOfSubmittedGroups: 15 } });
  });
  it("does not invent method evidence or math failure from a total-only answer or missing response", () => {
    const graph = segmentGraph(["A", "B", "C", "D"]);
    expect(evaluateSegmentAttempt(graph, { total: 6 })).toMatchObject({ coverage: "unobserved", deduplication: "unobserved", validity: "unobserved", uniqueCount: null, missing: [], groups: { status: "unobserved" }, total: { status: "correct" }, addition: { status: "unobserved" } });
    expect(evaluateSegmentAttempt(graph, {})).toMatchObject({ coverage: "unobserved", total: { status: "unobserved" } });
    expect(evaluateSegmentAttempt(graph, { pairs: [] })).toMatchObject({ coverage: "incomplete" });
  });
  it("keeps coverage, duplicate checks and arithmetic separate even when errors cancel out", () => {
    const graph = segmentGraph(["A", "B", "C"]);
    const result = evaluateSegmentAttempt(graph, { pairs: [...enumerateSegments(graph), { from: "B", to: "A" }], total: 3, groupCounts: [{ startId: "A", count: 1 }, { startId: "B", count: 2 }] });
    expect(result).toMatchObject({ coverage: "complete", deduplication: "repeated", groups: { status: "incorrect" }, total: { status: "correct" }, addition: { status: "correct" } });
  });
  it("supports vertical and unequal spacing without changing endpoint combinations", () => {
    const a = segmentGraph(["A", "B", "C", "D"], "horizontal", [0, 0.1, 0.8, 1]);
    const b = segmentGraph(["A", "B", "C", "D"], "vertical");
    expect(enumerateSegments(a)).toEqual(enumerateSegments(b));
  });
  it("rejects unsupported, repeated, coincident or unordered positions", () => {
    for (const labels of [["A", "B"], Array.from({ length: 13 }, (_, i) => "P" + i), ["A", "A", "C"]]) expect(() => segmentGraph(labels)).toThrow();
    const graph = segmentGraph(["A", "B", "C"]);
    expect(segmentGraphSchema.safeParse({ ...graph, positions: [graph.positions[0], { ...graph.positions[1], offset: 0 }, graph.positions[2]] }).success).toBe(false);
    expect(segmentGraphSchema.safeParse({ ...graph, positions: [...graph.positions].reverse() }).success).toBe(false);
  });
});

describe("reviewed segment course package", () => {
  it("includes exactly 16 student tasks and four adult cases tied to source document hashes", async () => {
    const template = reviewedSegmentCourse();
    expect(() => validateReviewedCourse(template)).not.toThrow();
    expect(template.questions).toHaveLength(16);
    expect(template.teacherCases.map((c) => c.id)).toEqual(["R03", "X01", "X02", "X03"]);
    for (const doc of template.provenance.documents) {
      const bytes = await readFile(new URL("../../" + doc.path, import.meta.url));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(doc.sha256);
    }
  });
  it("has an optional question bank and machine-readable usage/context instead of a compulsory 16-step lesson", () => {
    const preview = coursePreview(reviewedSegmentCourse());
    expect(preview.recommendedQuestionIds).toEqual(["D01", "D02", "G02", "G03", "G04", "I01", "I03"]);
    expect(preview.steps.filter((q) => q.usage === "core").map((q) => q.questionId)).toEqual(preview.recommendedQuestionIds);
    expect(preview.steps.filter((q) => q.usage === "support").map((q) => q.questionId)).toEqual(["D03", "D04", "G01", "G05", "G06", "I04"]);
    for (const id of ["I03", "I04"]) expect(preview.steps.find((q) => q.id === id)).toMatchObject({ graph: null, usesPreviousGraph: true, contextQuestionIds: ["I01", "I02"] });
    expect(preview.adaptationNote).toContain("尚未");
  });
  it("projects only current student content; deliberate G05 error remains a task, not a teacher key", () => {
    const template = reviewedSegmentCourse();
    for (const q of template.questions) {
      const view = studentStep(template, q.student.id)!;
      expect(Object.keys(view).sort()).toEqual(["graph", "id", "kind", "prompt", "questionId", "scaffold", "title", "usesPreviousGraph"]);
      expect(JSON.stringify(view)).not.toMatch(/"(?:teacher|answer|total|expected|parentScript|reason|teacherCases|capabilities|pairs|helpRule)"/);
    }
    expect(studentStep(template, "I01")!.prompt).not.toMatch(/15|5＋4/);
    expect(studentStep(template, "G05")!.prompt).toContain("＝54");
    expect(studentStep(template, "G05")!.prompt).not.toContain("55");
    for (const id of ["R03", "X01", "X02", "X03"]) expect(studentStep(template, id)).toBeNull();
  });
  it("rejects an internally inconsistent mathematical key", () => {
    const template = reviewedSegmentCourse();
    template.questions.find((q) => q.student.id === "I02")!.teacher.total = 15;
    expect(() => validateReviewedCourse(template)).toThrow("invalid_reviewed_answer");
    expect(courseContentHash({ a: 1, b: { c: 2 } })).toBe(courseContentHash({ b: { c: 2 }, a: 1 }));
  });
});
