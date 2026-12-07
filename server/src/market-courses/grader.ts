import { courseContentHash } from "../teaching/segment-course-template.js";
import { FRACTION_GRADER_VERSION, fractionAnswerSchema, fractionTaskSchema, type FractionAnswer, type FractionTask } from "./contracts.js";

type Check = "correct" | "incorrect";
export type FractionGrade =
  | { status: "invalid"; recordAttempt: false; answer: null; checks: null; advanceAllowed: false; feedback: string }
  | { status: Check; recordAttempt: true; answer: FractionAnswer; checks: { reference?: Check; representation?: Check; value?: Check };
      advanceAllowed: boolean; feedback: string; graderVersion: typeof FRACTION_GRADER_VERSION; taskFingerprint: string; variationFingerprint: string };
const equal = (n: number, d: number, a: number, b: number) => n * b === a * d;
function normalized(f: { numerator: number; denominator: number }) {
  let a = f.numerator, b = f.denominator;
  while (b) [a, b] = [b, a % b];
  return [f.numerator / a, f.denominator / a];
}
/** Semantic identity ignores author/course/task IDs, color, wording, option order and unreduced notation. */
export function fractionTaskFingerprints(rawTask: FractionTask) {
  const task = fractionTaskSchema.parse(rawTask);
  const math = { domain: task.mathOperation === "divide" ? "fraction_measurement_division.v1" : "fraction_of_fraction.v1", operation: task.mathOperation === "divide" ? "total_divided_by_unit" : "part_of_part",
    wholePortion: normalized(task.wholePortion), partPortion: normalized(task.partPortion) };
  return { taskFingerprint: courseContentHash({ ...math, response: task.kind }), variationFingerprint: courseContentHash(math) };
}

/** Call only with a task loaded from an approved server package, never an HTTP task/rule. */
export function gradeFractionTask(rawTask: FractionTask, rawAnswer: unknown): FractionGrade {
  const task = fractionTaskSchema.parse(rawTask), parsed = fractionAnswerSchema.safeParse(rawAnswer);
  if (!parsed.success || parsed.data.kind !== task.kind || task.mathOperation === "divide" && parsed.data.kind !== "reference_choice" && parsed.data.denominator !== "1") return {
    status: "invalid", recordAttempt: false, answer: null, checks: null, advanceAllowed: false,
    feedback: task.mathOperation === "divide" ? "请完成选项，并填写 0–999 的整数份数。" : "请完成选项；分子填写 0–999 的整数，分母填写 1–999 的整数。",
  };
  const answer = parsed.data;
  let checks: { reference?: Check; representation?: Check; value?: Check };
  if (task.kind === "reference_choice" && answer.kind === "reference_choice") {
    checks = { reference: answer.choiceId === "base" ? "correct" : "incorrect" };
  } else if (task.kind !== "reference_choice" && answer.kind !== "reference_choice") {
    const dividing = task.mathOperation === "divide";
    const expectedNumerator = task.wholePortion.numerator * (dividing ? task.partPortion.denominator : task.partPortion.numerator);
    const expectedDenominator = task.wholePortion.denominator * (dividing ? task.partPortion.numerator : task.partPortion.denominator);
    const value = equal(Number(answer.numerator), Number(answer.denominator), expectedNumerator, expectedDenominator);
    let representation = false;
    if (task.kind === "area_fraction" && answer.kind === "area_fraction") {
      const figure = task.diagram.figures.find(f => f.id === answer.figureId)!;
      representation = figure.selectedCells.every(c => task.diagram.baseCells.includes(c))
        && equal(figure.selectedCells.length, dividing ? task.diagram.rows * task.diagram.columns : task.diagram.baseCells.length, task.partPortion.numerator, task.partPortion.denominator);
    } else if (task.kind === "formula_fraction" && answer.kind === "formula_fraction") representation = answer.operation === (dividing ? "divide" : "multiply");
    checks = { representation: representation ? "correct" : "incorrect", value: value ? "correct" : "incorrect" };
  } else throw new Error("fraction_task_answer_mismatch");
  const correct = Object.values(checks).every(c => c === "correct");
  return { status: correct ? "correct" : "incorrect", recordAttempt: true, answer, checks,
    advanceAllowed: task.advancePolicy === "valid_submission" || correct,
    feedback: correct ? "这次提交符合题意。" : "这次提交还需要再想一想，可以查看提示。",
    graderVersion: FRACTION_GRADER_VERSION, ...fractionTaskFingerprints(task) };
}
