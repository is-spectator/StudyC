import { z } from "zod";

export const MARKET_PACKAGE_VERSION = "mkt-001.package.v1" as const;
export const FRACTION_GRADER_VERSION = "mkt-001.fractions.v1" as const;
const id = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().trim().min(1).max(2000);
const texts = z.array(text).min(1).max(12);
const version = z.number().int().min(1).max(2147483646);
export const reviewedMarketSourceSchema = z.object({
  kind: z.literal("reviewed_market_course"), courseId: id, releaseId: id,
  version, contentSha256: sha256Schema,
}).strict();
export type ReviewedMarketSource = z.infer<typeof reviewedMarketSourceSchema>;

const fraction = z.object({ numerator: z.number().int().min(1).max(99), denominator: z.number().int().min(2).max(99) })
  .strict().refine(v => v.numerator < v.denominator, "本课程只支持正真分数情境。");
const hint = z.object({ ordinal: z.number().int().min(1).max(3), evidenceLevel: z.enum(["P", "E"]), text }).strict();
const hints = z.array(hint).length(3).refine(v => v.every((h, i) => h.ordinal === i + 1), "提示必须按 1/2/3 排序。");
const target = z.object({
  knowledgeId: z.enum(["math-6a-u01-02", "math-6a-u01-03", "math-6a-u03-03"]), criterionId: id,
  use: z.enum(["scored", "supporting"]), checks: z.array(z.enum(["reference", "representation", "value"])).min(1).max(3),
}).strict();
// Absence retains the original multiplication package byte-for-byte after parsing.
const mathOperation = z.literal("divide").optional();
const common = { id, title: text, prompt: text, mathOperation, wholePortion: fraction, partPortion: fraction, hints, targets: z.array(target).min(1).max(4) };
const choice = z.object({
  ...common, kind: z.literal("reference_choice"), advancePolicy: z.literal("valid_submission"),
  options: z.array(z.object({ id: z.enum(["whole", "base", "outside"]), label: text }).strict()).length(3),
}).strict().refine(v => new Set(v.options.map(o => o.id)).size === 3, "参照范围选项必须唯一。");
const cellList = z.array(z.number().int().min(0).max(98)).min(1).max(99)
  .refine(v => new Set(v).size === v.length, "格子不能重复。");
const figure = z.object({ id: z.enum(["A", "B", "C"]), label: text, selectedCells: cellList }).strict();
const area = z.object({
  ...common, kind: z.literal("area_fraction"), advancePolicy: z.literal("correct_current_submission"),
  diagram: z.object({ rows: z.number().int().min(1).max(9), columns: z.number().int().min(1).max(9),
    indexing: z.literal("row_major"), baseCells: cellList, figures: z.array(figure).length(3) }).strict(),
}).strict().superRefine((v, ctx) => {
  const d = v.diagram, size = d.rows * d.columns;
  if (new Set(d.figures.map(f => f.id)).size !== 3 || [...d.baseCells, ...d.figures.flatMap(f => f.selectedCells)].some(c => c >= size))
    ctx.addIssue({ code: "custom", message: "面积图选项或格子范围无效。" });
  if (d.baseCells.length * v.wholePortion.denominator !== size * v.wholePortion.numerator)
    ctx.addIssue({ code: "custom", message: "底色范围必须与题目的原部分一致。" });
  // Division choices mark ONE group's capacity on the whole-unit scale. They do
  // not mark the quotient or partition the full supply into the answer's groups.
  const referenceSize = v.mathOperation === "divide" ? size : d.baseCells.length;
  const valid = d.figures.filter(f => f.selectedCells.every(c => d.baseCells.includes(c))
    && f.selectedCells.length * v.partPortion.denominator === referenceSize * v.partPortion.numerator);
  if (valid.length !== 1) ctx.addIssue({ code: "custom", message: "面积图必须有且只有一个正确选项。" });
});
const formula = z.object({
  ...common, kind: z.literal("formula_fraction"), advancePolicy: z.literal("correct_current_submission"),
  operations: z.tuple([z.literal("add"), z.literal("multiply"), z.literal("divide")]),
}).strict();
export const fractionTaskSchema = z.discriminatedUnion("kind", [choice, area, formula]);
export type FractionTask = z.infer<typeof fractionTaskSchema>;

// Preserve the submitted strings, including unreduced fractions and leading zeroes.
// Drafts may be incomplete; this schema is ONLY for submitted, gradable answers.
const numerator = z.string().regex(/^[0-9]{1,3}$/);
const denominator = z.string().regex(/^[0-9]{1,3}$/).refine(s => Number(s) > 0);
export const fractionAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reference_choice"), choiceId: z.enum(["whole", "base", "outside"]) }).strict(),
  z.object({ kind: z.literal("area_fraction"), figureId: z.enum(["A", "B", "C"]), numerator, denominator }).strict(),
  z.object({ kind: z.literal("formula_fraction"), operation: z.enum(["add", "multiply", "divide"]), numerator, denominator }).strict(),
]);
export type FractionAnswer = z.infer<typeof fractionAnswerSchema>;

const file = z.object({
  // Flat, local, non-executable import paths only. HTML is archived, never served by this module.
  path: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/).refine(p => !p.includes("..")),
  role: z.enum(["generated_reference", "reviewed_reference", "license"]), sha256: sha256Schema,
  bytes: z.number().int().positive().max(2_000_000),
}).strict();
export const reviewedCoursePackageSchema = z.object({
  schemaVersion: z.literal(MARKET_PACKAGE_VERSION), courseId: id, releaseId: id, version,
  contentStatus: z.enum(["draft", "reviewed"]),
  metadata: z.object({ title: text, subtitle: text, subject: z.literal("math"),
    level: z.literal("六年级上册"), estimatedMinutes: z.number().int().min(1).max(120),
    topics: texts, objectives: texts, prerequisites: texts, selfLearningBoundary: text,
    coverKind: z.enum(["fraction_area", "fraction_bottles"]), maturity: z.literal("reviewed_sample"), maturityLabel: z.literal("审核样课·试用") }).strict(),
  runtime: z.literal("openmaic_reviewed_html.v1"), graderVersion: z.literal(FRACTION_GRADER_VERSION),
  classroomStates: z.tuple([z.literal("opening"), z.literal("teaching"), z.literal("tasks"), z.literal("help"), z.literal("report")]),
  teaching: z.object({
    example: z.object({ wholePortion: fraction, partPortion: fraction, mathOperation }).strict(),
    standard: texts, supplement: texts,
    paths: z.tuple([z.literal("standard"), z.literal("supplement")]),
  }).strict(),
  tasks: z.tuple([choice, area, formula]),
  provenance: z.object({
    engine: z.literal("OpenMAIC"), generationRunId: text, generatedOn: z.iso.date(),
    editedAfterGeneration: z.literal(true), editor: text, reviewNote: text,
    textbook: z.object({ title: text, url: z.url(), printedPages: z.array(z.number().int().min(1).max(1000)).min(1).max(12),
      pdfPages: z.array(z.number().int().min(1).max(1000)).min(1).max(12), usage: z.literal("original_lesson_with_source_reference") }).strict(),
  }).strict(),
  assets: z.array(file).length(3),
}).strict().superRefine((v, ctx) => {
  if (new Set(v.tasks.map(t => t.id)).size !== v.tasks.length) ctx.addIssue({ code: "custom", message: "任务 ID 必须唯一。" });
  if (new Set(v.assets.map(a => a.path)).size !== 3 || new Set(v.assets.map(a => a.role)).size !== 3)
    ctx.addIssue({ code: "custom", message: "原生成稿、审核稿与许可文件必须分别存在。" });
  for (const task of v.tasks) {
    if (task.mathOperation === "divide") {
      const numerator = task.wholePortion.numerator * task.partPortion.denominator;
      const denominator = task.wholePortion.denominator * task.partPortion.numerator;
      if (numerator % denominator !== 0 || numerator / denominator < 2 || numerator / denominator > 12)
        ctx.addIssue({ code: "custom", message: "分装课程只接受恰好分完且商为2–12的题目，避免满瓶与余量歧义。" });
    }
    const allowed = task.kind === "reference_choice" ? ["reference"] : ["representation", "value"];
    if (task.targets.some(t => t.checks.some(c => !allowed.includes(c)) || new Set(t.checks).size !== t.checks.length))
      ctx.addIssue({ code: "custom", message: "知识目标引用了本题未评估的检查项。" });
    if (new Set(task.targets.map(t => `${t.knowledgeId}:${t.criterionId}`)).size !== task.targets.length)
      ctx.addIssue({ code: "custom", message: "知识目标不能重复。" });
  }
  if ((v.tasks.some(t => t.mathOperation === "divide") || v.teaching.example.mathOperation === "divide") && (v.tasks.some(t => t.mathOperation !== "divide") || v.teaching.example.mathOperation !== "divide"))
    ctx.addIssue({ code: "custom", message: "分数除法课程的诊断、练习、迁移和讲解必须使用同一运算语义。" });
  if (v.teaching.example.mathOperation === "divide") {
    const e = v.teaching.example, n = e.wholePortion.numerator * e.partPortion.denominator, d = e.wholePortion.denominator * e.partPortion.numerator;
    if (n % d !== 0 || n / d < 2 || n / d > 12) ctx.addIssue({ code: "custom", message: "讲解例题同样必须恰好分完，商为2–12。" });
  }
});
export type ReviewedCoursePackage = z.infer<typeof reviewedCoursePackageSchema>;
