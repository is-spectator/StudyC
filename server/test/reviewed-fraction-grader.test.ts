import { beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { inspectCoursePackage } from "../src/market-courses/packages.js";
import { fractionTaskFingerprints, gradeFractionTask } from "../src/market-courses/grader.js";
import { reviewedCoursePackageSchema, type ReviewedCoursePackage } from "../src/market-courses/contracts.js";

let course: ReviewedCoursePackage;
beforeAll(async () => { course = (await inspectCoursePackage(fileURLToPath(new URL("../course-packages/fraction-garden/1", import.meta.url)))).manifest; });
const areaAnswer = (numerator: unknown, denominator: unknown, figureId = "A") => ({ kind: "area_fraction", figureId, numerator, denominator });

describe("MKT-001 fraction grading preserves the child's mathematical evidence", () => {
  it.each([["1", "3"], ["2", "6"], ["4", "12"], ["333", "999"], ["002", "006"]])("accepts equivalent %s/%s and retains the exact submitted strings", (n, d) => {
    const answer = areaAnswer(n, d);
    expect(gradeFractionTask(course.tasks[1], answer)).toMatchObject({ status: "correct", recordAttempt: true, answer, advanceAllowed: true });
  });
  it.each([["0", "5"], ["2", "1"], ["999", "1"], ["1", "2"], ["0", "001"]])("records valid but incorrect %s/%s", (n, d) => {
    expect(gradeFractionTask(course.tasks[1], areaAnswer(n, d))).toMatchObject({ status: "incorrect", recordAttempt: true, checks: { representation: "correct", value: "incorrect" }, advanceAllowed: false });
  });
  it.each([["", "3"], ["1", ""], ["1", "0"], ["1", "000"], ["-1", "3"], ["1.0", "3"], ["1", "-3"], ["1000", "3000"], ["1e0", "3"], ["１", "３"], [" 1", "3"], [1, 3], [null, "3"], ["1", "3.0"]])("does not manufacture an attempt from invalid input %s/%s", (n, d) => {
    expect(gradeFractionTask(course.tasks[1], areaAnswer(n, d))).toMatchObject({ status: "invalid", recordAttempt: false, answer: null, advanceAllowed: false });
  });
  it.each(["B", "C"])("rejects diagram %s even when the fraction is correct", figureId => {
    expect(gradeFractionTask(course.tasks[1], areaAnswer("1", "3", figureId))).toMatchObject({ status: "incorrect", checks: { representation: "incorrect", value: "correct" } });
  });
  it.each([["multiply", "2", "5", "correct"], ["multiply", "6", "15", "correct"], ["add", "2", "5", "incorrect"], ["divide", "6", "15", "incorrect"], ["multiply", "9", "15", "incorrect"]])("grades transfer operation %s with %s/%s as %s", (operation, n, d, status) => {
    expect(gradeFractionTask(course.tasks[2], { kind: "formula_fraction", operation, numerator: n, denominator: d }).status).toBe(status);
  });
  it("lets a valid wrong diagnosis reach teaching while recording the wrong reference", () => {
    expect(gradeFractionTask(course.tasks[0], { kind: "reference_choice", choiceId: "whole" })).toMatchObject({ status: "incorrect", advanceAllowed: true, checks: { reference: "incorrect" } });
    expect(gradeFractionTask(course.tasks[0], { kind: "reference_choice", choiceId: "base" })).toMatchObject({ status: "correct", advanceAllowed: true });
    expect(gradeFractionTask(course.tasks[0], { kind: "reference_choice", choiceId: "invented" })).toMatchObject({ status: "invalid", recordAttempt: false });
  });
  it("rejects answers for the wrong task and any client grading/identity fields", () => {
    for (const answer of [{ kind: "reference_choice", choiceId: "base" }, { ...areaAnswer("1", "3"), correct: true }, { ...areaAnswer("1", "3"), learnerId: "other" }, areaAnswer("1", "3", "D"), null])
      expect(gradeFractionTask(course.tasks[1], answer)).toMatchObject({ status: "invalid", recordAttempt: false });
  });
  it("does not leak the correct option or expected fraction in error feedback", () => {
    const result = gradeFractionTask(course.tasks[1], areaAnswer("0", "1", "B"));
    expect(result.feedback).not.toMatch(/图A|1\/3|2\/6/);
    expect(result).not.toHaveProperty("expected");
    expect(result).not.toHaveProperty("mastered");
  });
  it("does not mint new task evidence from renamed IDs, reordered figures or unreduced operands", () => {
    const task = course.tasks[1], changed = structuredClone(task);
    changed.id = "another-course-task"; changed.title = "新标题"; changed.diagram.figures.reverse();
    changed.wholePortion = { numerator: 4, denominator: 6 };
    expect(fractionTaskFingerprints(changed)).toEqual(fractionTaskFingerprints(task));
    const different = structuredClone(course.tasks[2]); different.wholePortion = { numerator: 4, denominator: 5 };
    expect(fractionTaskFingerprints(different).variationFingerprint).not.toBe(fractionTaskFingerprints(course.tasks[2]).variationFingerprint);
  });
  it("separates help ordinal from exposure strength and prevents duplicate hints/unknown checks", () => {
    expect(course.tasks[0].hints.map(h => h.evidenceLevel)).toEqual(["P", "E", "E"]);
    expect(course.tasks[1].hints[2]).toMatchObject({ ordinal: 3, evidenceLevel: "P" });
    const duplicate = structuredClone(course); duplicate.tasks[1].hints[1]!.ordinal = 1;
    expect(reviewedCoursePackageSchema.safeParse(duplicate).success).toBe(false);
    const wrongCheck = structuredClone(course); wrongCheck.tasks[0].targets[0]!.checks = ["value"];
    expect(reviewedCoursePackageSchema.safeParse(wrongCheck).success).toBe(false);
  });
  it("rejects inconsistent or ambiguous area diagrams before they can be graded", () => {
    for (const mutation of [
      (c: ReviewedCoursePackage) => { c.tasks[1].diagram.baseCells = [0, 1]; },
      (c: ReviewedCoursePackage) => { c.tasks[1].diagram.figures[1]!.selectedCells = [0, 1]; },
      (c: ReviewedCoursePackage) => { c.tasks[1].diagram.figures[0]!.selectedCells = [0, 7]; },
    ]) { const bad = structuredClone(course); mutation(bad); expect(reviewedCoursePackageSchema.safeParse(bad).success).toBe(false); }
  });
});
