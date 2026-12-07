import { expect, it } from "vitest";
import { fractionTaskSchema } from "../src/market-courses/contracts.js";
import { gradeFractionTask, fractionTaskFingerprints } from "../src/market-courses/grader.js";
import { compilePractice, gradePractice, practiceDefinitionSchema, practiceFingerprint, practiceOriginalVariationFingerprint, practiceSource, readPractice, validatePracticeChange } from "../src/market-courses/practice.js";

const hints = [1, 2, 3].map(ordinal => ({ ordinal, evidenceLevel: "P", text: "先辨认总量与每份量。" }));
const common = { id: "practice", title: "装果汁", prompt: "2/3 升果汁，每瓶装 1/6 升，选择一瓶容量并填写瓶数。", mathOperation: "divide", wholePortion: { numerator: 2, denominator: 3 }, partPortion: { numerator: 1, denominator: 6 }, hints,
  targets: [{ knowledgeId: "math-6a-u03-03", criterionId: "unit-grouping", use: "scored", checks: ["representation", "value"] }] };
const area = fractionTaskSchema.parse({ ...common, kind: "area_fraction", advancePolicy: "correct_current_submission", diagram: { rows: 1, columns: 6, indexing: "row_major", baseCells: [0, 1, 2, 3], figures: [
  { id: "A", label: "一格是一瓶", selectedCells: [0] }, { id: "B", label: "两格是一瓶", selectedCells: [0, 1] }, { id: "C", label: "全部是一瓶", selectedCells: [0, 1, 2, 3] },
] } });
const formula = fractionTaskSchema.parse({ ...common, id: "transfer", kind: "formula_fraction", advancePolicy: "correct_current_submission", operations: ["add", "multiply", "divide"] });
const proposal = { version: 1, mathOperation: "divide", measurementUnit: "升", wholeLabel: "果汁", partLabels: ["果汁总量", "每瓶容量"], factors: [{ numerator: 2, denominator: 3 }, { numerator: 1, denominator: 6 }], focus: "reference", support: "guided", reason: "先分清每份量，再计算份数。" };
const answer = { kind: "nested_fraction", referenceId: "vegetable", operation: "divide", numerator: "4", denominator: "1" } as const;

it("grades capacity and integer quotient independently without accepting invisible fractional denominators", () => {
  expect(gradeFractionTask(area, { kind: "area_fraction", figureId: "A", numerator: "4", denominator: "1" })).toMatchObject({ status: "correct" });
  expect(gradeFractionTask(area, { kind: "area_fraction", figureId: "A", numerator: "8", denominator: "2" })).toMatchObject({ status: "invalid", recordAttempt: false });
  expect(gradeFractionTask(area, { kind: "area_fraction", figureId: "B", numerator: "4", denominator: "1" })).toMatchObject({ status: "incorrect", checks: { representation: "incorrect", value: "correct" } });
  expect(gradeFractionTask(area, { kind: "area_fraction", figureId: "A", numerator: "3", denominator: "1" })).toMatchObject({ status: "incorrect", checks: { representation: "correct", value: "incorrect" } });
  expect(gradeFractionTask(formula, { kind: "formula_fraction", operation: "divide", numerator: "4", denominator: "1" })).toMatchObject({ status: "correct" });
  expect(gradeFractionTask(formula, { kind: "formula_fraction", operation: "multiply", numerator: "4", denominator: "1" })).toMatchObject({ status: "incorrect", checks: { representation: "incorrect", value: "correct" } });
  const invalid = gradeFractionTask(area, { kind: "area_fraction", figureId: "A", numerator: "", denominator: "1" });
  expect(invalid).toMatchObject({ status: "invalid", recordAttempt: false }); expect(invalid.feedback).toContain("整数份数"); expect(invalid.feedback).not.toContain("分母");
});

it("uses the whole-unit scale for division capacity figures and keeps mathematical identities separate", () => {
  const wrong = structuredClone(area); if (wrong.kind !== "area_fraction") throw Error(); wrong.diagram.figures[0]!.selectedCells = [0, 1, 2];
  expect(fractionTaskSchema.safeParse(wrong).success).toBe(false);
  const multiply = { ...formula }; delete multiply.mathOperation;
  expect(fractionTaskFingerprints(formula).variationFingerprint).not.toBe(fractionTaskFingerprints(multiply).variationFingerprint);
});

it("compiles an actual measurement-division task with separate same-unit bars and deterministic grading", () => {
  const d = compilePractice(proposal, "adapt", "divide");
  expect(d).toMatchObject({ version: 3, graderVersion: "reviewed-division-fraction.v1", task: { mathOperation: "divide", measurementUnit: "升", groupLabel: "瓶", presentation: { mode: "guided" } } });
  expect(d.task.diagram).toMatchObject({ rows: 1, columns: 6, layers: [{ id: "total", cells: [0, 1, 2, 3] }, { id: "unit", cells: [0] }] });
  expect(d.task.prompt).toContain("2/3 升果汁"); expect(d.task.prompt).toContain("每瓶 1/6 升"); expect(d.task.prompt).not.toContain("4瓶");
  expect(gradePractice(d, answer)).toMatchObject({ status: "correct", graderVersion: "reviewed-division-fraction.v1" });
  expect(gradePractice(d, { ...answer, operation: "multiply" })).toMatchObject({ status: "incorrect", checks: { reference: "correct", representation: "incorrect", value: "correct" } });
  expect(gradePractice(d, { ...answer, referenceId: "whole" })).toMatchObject({ status: "incorrect", checks: { reference: "incorrect", value: "correct" } });
  expect(gradePractice(d, { ...answer, denominator: "0" })).toBeNull();
  expect(gradePractice(d, { ...answer, numerator: "8", denominator: "2" })).toBeNull();
  expect(practiceOriginalVariationFingerprint(d)).toBe(fractionTaskFingerprints(area).variationFingerprint);
  expect(practiceDefinitionSchema.parse(d)).toEqual(d);
});

it("rejects cross-course operations, non-whole groups and unreadable common scales before publishing any activity", () => {
  expect(() => compilePractice(proposal, "adapt")).toThrow();
  const { mathOperation: _m, measurementUnit: _u, ...oldProposal } = proposal;
  expect(() => compilePractice(oldProposal, "adapt", "divide")).toThrow();
  for (const factors of [[{ numerator: 3, denominator: 4 }, { numerator: 1, denominator: 2 }], [{ numerator: 1, denominator: 2 }, { numerator: 2, denominator: 3 }], [{ numerator: 5, denominator: 7 }, { numerator: 1, denominator: 2 }]])
    expect(() => compilePractice({ ...proposal, factors }, "adapt", "divide")).toThrow();
  expect(() => compilePractice({ ...proposal, factors: [{ numerator: 1, denominator: 1 }, { numerator: 1, denominator: 4 }] }, "adapt", "divide")).toThrow();
  expect(() => compilePractice({ ...proposal, measurementUnit: "瓶" }, "adapt", "divide")).toThrow();
  expect(() => compilePractice({ ...proposal, measurementUnit: "米" }, "adapt", "divide")).toThrow();
  expect(() => compilePractice({ ...proposal, measurementUnit: "米", partLabels: ["果汁总量", "每段长度"] }, "adapt", "divide")).toThrow();
  expect(() => compilePractice({ ...proposal, wholeLabel: "丝带" }, "adapt", "divide")).toThrow();
  expect(compilePractice({ ...proposal, measurementUnit: "米", wholeLabel: "丝带", partLabels: ["丝带总长", "每段长度"] }, "adapt", "divide")).toMatchObject({ version: 3, task: { groupLabel: "段" } });
});

it("varies division difficulty, keeps operation-specific fingerprints and replays version-three events", () => {
  const current = compilePractice(proposal, "adapt", "divide");
  const harder = compilePractice({ ...proposal, factors: [{ numerator: 5, denominator: 6 }, { numerator: 1, denominator: 12 }], support: "standard" }, "harder", "divide");
  expect(() => validatePracticeChange(harder, { factors: current.task.factors, support: "guided", task: current.task }, "harder")).not.toThrow();
  expect(() => validatePracticeChange(current, { factors: harder.task.factors, support: "standard", task: harder.task }, "harder")).toThrow();
  const multiply = compilePractice({ version: 1, wholeLabel: "果园", partLabels: ["苹果园", "成熟苹果园"], factors: proposal.factors, focus: "reference", support: "guided", reason: "联系部分。" }, "adapt");
  expect(practiceFingerprint(current)).not.toBe(practiceFingerprint(multiply));
  const restored = readPractice([{ step_id: "fraction-bottles:practice", kind: "practice_selected", created_at: new Date(), data: { practiceId: "example-activity", definition: current, contentSha256: practiceSource(current).contentSha256 } }], "fraction-bottles:practice");
  expect(restored?.definition).toEqual(current);
});

it("all bounded same-unit whole-group cases compile exact bars and quotient grades", () => {
  let checked = 0;
  for (let td = 2; td <= 12; td++) for (let tn = 1; tn < td; tn++) for (let ud = 2; ud <= 12; ud++) for (let un = 1; un < ud; un++) {
    const quotient = tn * ud / (td * un); if (!Number.isInteger(quotient) || quotient < 2 || quotient > 12) continue;
    const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
    const dt = td / gcd(tn, td), du = ud / gcd(un, ud), columns = dt * du / gcd(dt, du); if (columns > 12) continue;
    const d = compilePractice({ ...proposal, factors: [{ numerator: tn, denominator: td }, { numerator: un, denominator: ud }] }, "adapt", "divide");
    expect(d.task.diagram.layers[0]!.cells.length / d.task.diagram.layers[1]!.cells.length).toBe(quotient);
    expect(gradePractice(d, { ...answer, numerator: String(quotient) })?.status).toBe("correct"); checked++;
  }
  expect(checked).toBeGreaterThan(50);
});
