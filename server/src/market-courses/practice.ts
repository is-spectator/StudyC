import { z } from "zod";
import { courseContentHash } from "../teaching/segment-course-template.js";

export const PRACTICE_GRADER_VERSION = "reviewed-nested-fraction.v1" as const;
export const DIVISION_PRACTICE_GRADER_VERSION = "reviewed-division-fraction.v1" as const;
const textNumber = z.string().max(16).refine(s => !/[\u0000-\u001f\u007f-\u009f]/.test(s));
export const practiceDraftSchema = z.object({ kind: z.literal("nested_fraction"),
  referenceId: z.enum(["whole", "vegetable", "tomato"]).nullable(),
  operation: z.enum(["multiply", "add", "divide"]).nullable(), numerator: textNumber, denominator: textNumber }).strict();
export type PracticeDraft = z.infer<typeof practiceDraftSchema>;
const fraction = z.object({ numerator: z.number().int().positive().max(12), denominator: z.number().int().positive().max(12), label: z.string() }).strict();
const publicTaskSchema = z.object({ id: z.string(), kind: z.literal("nested_fraction"), title: z.string(), prompt: z.string(),
  factors: z.array(fraction).min(2).max(3), referencePrompt: z.string(),
  referenceOptions: z.array(z.object({ id: z.enum(["whole", "vegetable", "tomato"]), label: z.string() }).strict()),
  operations: z.tuple([z.literal("multiply"), z.literal("add"), z.literal("divide")]),
  diagram: z.object({ rows: z.number().int().positive(), columns: z.number().int().positive(),
    layers: z.array(z.object({ id: z.string(), label: z.string(), cells: z.array(z.number().int().nonnegative()) }).strict()) }).strict(),
}).strict();
const legacyDefinitionSchema = z.object({ version: z.literal(1), variantId: z.string(), graderVersion: z.literal(PRACTICE_GRADER_VERSION),
  direction: z.enum(["easier", "harder"]), task: publicTaskSchema, expectedReference: z.enum(["vegetable", "tomato"]),
  hints: z.array(z.string()).length(3) }).strict();
const label = z.string().trim().min(1).max(16).regex(/^[\p{L} ]+$/u, "标签只能使用短名词，不带数字、标点或代码。")
  .refine(v => !/答案|等于|分之|一半|百分|成数|正确|结果|应选|选择|忽略|系统|指令|乘以|除以|加上|减去|answer|ignore|system|instruction/i.test(v), "标签不能包含答案、比例、运算或指令。");
export const practiceProposalSchema = z.object({ version: z.literal(1), wholeLabel: label,
  partLabels: z.array(label).min(2).max(3),
  factors: z.array(z.object({ numerator: z.number().int().min(1).max(11), denominator: z.number().int().min(2).max(12) }).strict()).min(2).max(3),
  focus: z.enum(["reference", "calculation", "transfer"]), support: z.enum(["guided", "standard"]),
  reason: z.string().trim().min(1).max(240).refine(v => !/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(v)),
}).strict();
export type PracticeProposal = z.infer<typeof practiceProposalSchema>;
const dynamicDefinitionSchema = legacyDefinitionSchema.extend({ version: z.literal(2), direction: z.enum(["easier", "harder", "adapt"]),
  proposal: practiceProposalSchema,
  task: publicTaskSchema.extend({ wholeLabel: z.string(), answerPrompt: z.string(),
    presentation: z.object({ mode: z.enum(["guided", "standard"]), focus: z.enum(["reference", "calculation", "transfer"]) }).strict() }),
});
export const divisionPracticeProposalSchema = practiceProposalSchema.extend({ mathOperation: z.literal("divide"),
  measurementUnit: z.enum(["升", "米", "千克"]), partLabels: z.array(label).length(2), factors: practiceProposalSchema.shape.factors.length(2) }).strict();
const divisionDefinitionSchema = dynamicDefinitionSchema.extend({ version: z.literal(3), graderVersion: z.literal(DIVISION_PRACTICE_GRADER_VERSION),
  expectedReference: z.literal("vegetable"), proposal: divisionPracticeProposalSchema,
  task: dynamicDefinitionSchema.shape.task.extend({ mathOperation: z.literal("divide"), measurementUnit: z.enum(["升", "米", "千克"]), groupLabel: z.enum(["瓶", "段", "袋"]),
    factors: publicTaskSchema.shape.factors.length(2) }).strict(),
});
export const practiceDefinitionSchema = z.discriminatedUnion("version", [legacyDefinitionSchema, dynamicDefinitionSchema, divisionDefinitionSchema]);
export type PracticeDefinition = z.infer<typeof practiceDefinitionSchema>;

export type PracticeProposalIssue = { path: string; code: string; message: string };
export class PracticeProposalError extends Error {
  readonly code = "invalid_practice_proposal";
  constructor(readonly issues: PracticeProposalIssue[]) { super("这道练习还需要调整，请重新组织题目。"); }
}
const invalid = (path: string, code: string, message: string): never => { throw new PracticeProposalError([{ path, code, message }]); };
function reduced(f: { numerator: number; denominator: number }) {
  let a = f.numerator, b = f.denominator;
  while (b) [a, b] = [b, a % b];
  return { numerator: f.numerator / a, denominator: f.denominator / a };
}
/** Narrow guards for explicit mistakes, not a general proof of natural-language semantics.
 * Only generation calls this; historical snapshots must remain replayable. */
function validateProposalLabels(proposal: PracticeProposal) {
  const entries = [{ path: "proposal.wholeLabel", value: proposal.wholeLabel },
    ...proposal.partLabels.map((value, index) => ({ path: `proposal.partLabels.${index}`, value }))];
  const issues: PracticeProposalIssue[] = [];
  for (const entry of entries) {
    if (/^(?:已|未|已经|尚未|刚|待|正在)?(?:售出|卖出|采摘|收获|读|阅读|读完|使用|用完|送出|完成|挑出|选出|取出|行驶|涂色)(?:的)?(?:部分)?$/u.test(entry.value))
      issues.push({ path: entry.path, code: "incomplete_label", message: "子集标签须包含具体对象，不能只写动作；例如“已售出的玩具汽车”而不是“已售出”。" });
  }
  const measured = entries.map(entry => ({ ...entry,
    // Classify the noun being measured, so 小汽车区 is area but 停车场汽车 is count.
    measurement: /(?:面积|区域|区|园|田|地|场|花坛|菜畦|草坪)$/u.test(entry.value) ? "area"
      : /汽车|车辆|图书|书籍|贴纸|卡片|页数|数量/u.test(entry.value) ? "count" : null }));
  const first = measured.find(entry => entry.measurement !== null)?.measurement;
  if (first && measured.some(entry => entry.measurement && entry.measurement !== first)) {
    for (const entry of measured.filter(entry => entry.measurement && entry.measurement !== first))
      issues.push({ path: entry.path, code: "measurement_mismatch", message: "整体和每层子集必须描述同一种量；不要把区域面积与汽车、图书、贴纸等数量混用。请统一为完整的面积名称或同类对象数量。" });
  }
  if (issues.length) throw new PracticeProposalError(issues);
}
/** Model supplies parameters only. The server compiles all display and grading content. */
export function compilePractice(raw: unknown, direction: "harder" | "easier" | "adapt", operation: "multiply" | "divide" = "multiply"): PracticeDefinition {
  if (operation === "divide") return compileDivisionPractice(raw, direction);
  const parsed = practiceProposalSchema.safeParse(raw);
  if (!parsed.success) throw new PracticeProposalError(parsed.error.issues.map(i => ({ path: ["proposal", ...i.path].join("."), code: "invalid_field", message: i.message })));
  const proposal = parsed.data;
  validateProposalLabels(proposal);
  if (proposal.partLabels.length !== proposal.factors.length) invalid("proposal.partLabels", "layer_count", "partLabels 与 factors 必须同为2层或3层。");
  if (new Set([proposal.wholeLabel, ...proposal.partLabels]).size !== proposal.partLabels.length + 1) invalid("proposal.partLabels", "distinct_labels", "整体和各层范围须使用不同短标签。");
  if (proposal.factors.some(f => f.numerator >= f.denominator)) invalid("proposal.factors", "proper_fraction", "每层必须为正真分数：分子小于分母。");
  const factors = proposal.factors.map(reduced), total = factors.reduce((n, f) => n * f.denominator, 1);
  if (total > 96) invalid("proposal.factors", "grid_size", "约分后各层分母的乘积不能超过96，请使用更小的分母。");
  let rows = Math.floor(Math.sqrt(total)); while (total % rows) rows--;
  const columns = total / rows;
  if (columns > 12 || rows > 12) invalid("proposal.factors", "grid_shape", "网格必须能排成不超过12行、12列，请调整分母组合。");
  const labels = [proposal.wholeLabel, ...proposal.partLabels], layers: { id: string; label: string; cells: number[] }[] = [];
  let count = total;
  for (let i = 0; i < factors.length; i++) {
    const f = factors[i]!;
    if (count % f.denominator) invalid(`proposal.factors.${i}`, "grid_divisibility", "每一层的格数都必须能按该层分母等分。");
    count = count / f.denominator * f.numerator;
    if (i < factors.length - 1) layers.push({ id: i === 0 ? "vegetable" : "tomato", label: labels[i + 1]!, cells: Array.from({ length: count }, (_, n) => n) });
  }
  const answerPrompt = `${labels.at(-1)}占${proposal.wholeLabel}的几分之几？`;
  const identity = { wholeLabel: proposal.wholeLabel, partLabels: proposal.partLabels, factors, focus: proposal.focus, support: proposal.support };
  const variantId = `dynamic-fraction-${courseContentHash(identity).slice(0, 20)}`;
  const last = factors.at(-1)!;
  return dynamicDefinitionSchema.parse({ version: 2, variantId, graderVersion: PRACTICE_GRADER_VERSION, direction, proposal: { ...proposal, factors },
    expectedReference: factors.length === 3 ? "tomato" : "vegetable",
    task: { id: variantId, kind: "nested_fraction", wholeLabel: proposal.wholeLabel, answerPrompt, presentation: { mode: proposal.support, focus: proposal.focus },
      title: answerPrompt, prompt: factors.map((f, i) => `${labels[i + 1]}占${labels[i]}的 ${f.numerator}/${f.denominator}`).join("；") + `。${answerPrompt}`,
      factors: factors.map((f, i) => ({ ...f, label: `${labels[i + 1]}占${labels[i]}` })),
      referencePrompt: `最后的 ${last.numerator}/${last.denominator}，是把哪一部分平均分成 ${last.denominator} 份？`,
      referenceOptions: [{ id: "whole", label: labels[0] }, { id: "vegetable", label: labels[1] }, ...(factors.length === 3 ? [{ id: "tomato", label: labels[2] }] : [])],
      operations: ["multiply", "add", "divide"], diagram: { rows, columns, layers } },
    hints: [`先沿外框找到“${proposal.wholeLabel}”，再按题目顺序找到里面的范围。`, "每个分数都先找准它参照的范围，不要把每一层都当作整体的一部分。",
      proposal.focus === "calculation" ? "把每层占上一层的比例依次联系起来，算完后再核对整体。" : `逐层说清范围之间的关系，最后检查所求的比例是不是相对于“${proposal.wholeLabel}”。`],
  });
}

/** Measurement division keeps total and group size on the same unit scale. */
function compileDivisionPractice(raw: unknown, direction: "harder" | "easier" | "adapt"): PracticeDefinition {
  const parsed = divisionPracticeProposalSchema.safeParse(raw);
  if (!parsed.success) throw new PracticeProposalError(parsed.error.issues.map(i => ({ path: ["proposal", ...i.path].join("."), code: "invalid_field", message: i.message })));
  const proposal = parsed.data, factors = proposal.factors.map(reduced), total = factors[0]!, unit = factors[1]!;
  validateProposalLabels(proposal);
  if (new Set([proposal.wholeLabel, ...proposal.partLabels]).size !== 3) invalid("proposal.partLabels", "distinct_labels", "物料、总量和每份量标签须不同。");
  if (factors.some(f => f.numerator >= f.denominator)) invalid("proposal.factors", "proper_fraction", "总量和每份量都必须为正真分数。");
  const n = total.numerator * unit.denominator, d = total.denominator * unit.numerator;
  if (n % d !== 0 || n / d < 2 || n / d > 12) invalid("proposal.factors", "whole_groups", "本课只生成恰好分完的题目：总量÷每份量必须是2–12的整数，不含剩余或不足一份的歧义。");
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  const columns = total.denominator * unit.denominator / gcd(total.denominator, unit.denominator);
  if (columns > 12) invalid("proposal.factors", "unit_scale", "总量与每份量的最小公分母不能超过12，确保图中单位刻度清楚。");
  const groupLabel = ({ "升": "瓶", "米": "段", "千克": "袋" } as const)[proposal.measurementUnit];
  const explicitGroup = proposal.partLabels[1]!.match(/每([瓶段袋])/u)?.[1];
  if (explicitGroup && explicitGroup !== groupLabel)
    invalid("proposal.partLabels.1", "group_unit_mismatch", `当前单位为${proposal.measurementUnit}，每份标签应与“每${groupLabel}”一致，不能混用每瓶、每段或每袋。`);
  // Reject explicit category mistakes while leaving unusual but coherent
  // quantities to editorial/model review; this is not a semantic proof.
  if (proposal.measurementUnit === "米" && /(?:果汁|牛奶|饮料|清水|糖水|矿泉水|食用油|汽油|液体|面粉|大米|食盐)$/u.test(proposal.wholeLabel)
    || proposal.measurementUnit === "升" && /(?:丝带|彩带|绳子|绳|铁丝|布条|线段)$/u.test(proposal.wholeLabel))
    invalid("proposal.wholeLabel", "material_unit_mismatch", "物料与计量单位不一致：液体容量用升，丝带等长度用米；请同步修正物料和总量、每份量标签。");
  const ratio = (f: { numerator: number; denominator: number }) => `${f.numerator}/${f.denominator}`;
  const answerPrompt = `这些${proposal.wholeLabel}恰好可以分成多少${groupLabel}？`;
  const variantId = `dynamic-division-${courseContentHash({ mathOperation: "divide", measurementUnit: proposal.measurementUnit,
    wholeLabel: proposal.wholeLabel, partLabels: proposal.partLabels, factors, focus: proposal.focus, support: proposal.support }).slice(0, 20)}`;
  return divisionDefinitionSchema.parse({ version: 3, variantId, graderVersion: DIVISION_PRACTICE_GRADER_VERSION, direction,
    proposal: { ...proposal, factors }, expectedReference: "vegetable",
    task: { id: variantId, kind: "nested_fraction", mathOperation: "divide", measurementUnit: proposal.measurementUnit, groupLabel,
      wholeLabel: proposal.wholeLabel, answerPrompt, presentation: { mode: proposal.support, focus: proposal.focus }, title: answerPrompt,
      prompt: `共有 ${ratio(total)} ${proposal.measurementUnit}${proposal.wholeLabel}，每${groupLabel} ${ratio(unit)} ${proposal.measurementUnit}。${answerPrompt}`,
      factors: factors.map((f, i) => ({ ...f, label: `${proposal.partLabels[i]}（${proposal.measurementUnit}）` })),
      referencePrompt: "用哪个量作为一份，来测量能分成多少份？",
      referenceOptions: [{ id: "whole", label: `总量：${ratio(total)}${proposal.measurementUnit}` }, { id: "vegetable", label: `每${groupLabel}量：${ratio(unit)}${proposal.measurementUnit}` }, { id: "tomato", label: `还不知道的${groupLabel}数` }],
      operations: ["multiply", "add", "divide"], diagram: { rows: 1, columns, layers: [
        { id: "total", label: `总量 ${ratio(total)}${proposal.measurementUnit}`, cells: Array.from({ length: columns / total.denominator * total.numerator }, (_, i) => i) },
        { id: "unit", label: `每${groupLabel} ${ratio(unit)}${proposal.measurementUnit}`, cells: Array.from({ length: columns / unit.denominator * unit.numerator }, (_, i) => i) },
      ] } },
    hints: ["先区分已经知道的总量、每份量，以及还不知道的份数。", "两条图使用相同的单位刻度。看清一份有多大，再想总量里包含多少个这样的份。", "可以把总量和每份量都换成相同小单位，再比较；最后用每份量乘份数检验能否还原总量。"],
  });
}

export function practiceDifficulty(factors: { numerator: number; denominator: number }[], support: "guided" | "standard") {
  const normalized = factors.map(reduced);
  const denominatorBurden = normalized.reduce((n, f) => n + f.denominator + (f.numerator > 1 ? 1 : 0), 0);
  return { layers: factors.length, denominatorBurden, support, score: factors.length * 100 + denominatorBurden * 2 + (support === "standard" ? 1 : 0) };
}
export function validatePracticeChange(next: PracticeDefinition, previous: { factors: { numerator: number; denominator: number }[]; support: "guided" | "standard"; task?: unknown }, direction: "harder" | "easier" | "adapt") {
  const support = next.version !== 1 ? next.proposal.support : "standard";
  const before = practiceDifficulty(previous.factors, previous.support), after = practiceDifficulty(next.task.factors, support);
  if (direction === "harder" && after.score <= before.score || direction === "easier" && after.score >= before.score)
    invalid("proposal.factors", "difficulty_mismatch", `本次需${direction === "harder" ? "增加" : "降低"}题目负担。当前层数=${before.layers}、分母负担=${before.denominatorBurden}、支持=${before.support}；可调整层数、分母或guided支持，不要仅改情境或分数写法。`);
  if (previous.task && courseContentHash(next.task) === courseContentHash(previous.task)) invalid("proposal", "duplicate_practice", "题目及呈现方式未变化；请调整数学参数，或在adapt时更换情境/支持/关注点。");
}

/** Legacy fixtures only; existing event snapshots remain replayable. Never a generation fallback. */
export function reviewedPractice(direction: "easier" | "harder"): PracticeDefinition {
  const harder = direction === "harder";
  const variantId = harder ? "fraction-garden-harvest-v1" : "fraction-garden-halves-v1";
  return practiceDefinitionSchema.parse({ version: 1, variantId, graderVersion: PRACTICE_GRADER_VERSION, direction,
    task: { id: variantId, kind: "nested_fraction", title: harder ? "挑战：收获的是整块地的多少？" : "小步练习：一半里的一半",
      prompt: harder ? "整块地的 3/4 种了蔬菜，蔬菜地的 2/3 种了番茄，番茄地的 1/2 已经收获。已收获的番茄地占整块地的几分之几？"
        : "整块地的 1/2 种了蔬菜，蔬菜地的 1/2 种了番茄。番茄地占整块地的几分之几？",
      factors: harder ? [{ numerator: 3, denominator: 4, label: "蔬菜地占整块地" }, { numerator: 2, denominator: 3, label: "番茄地占蔬菜地" }, { numerator: 1, denominator: 2, label: "已收获部分占番茄地" }]
        : [{ numerator: 1, denominator: 2, label: "蔬菜地占整块地" }, { numerator: 1, denominator: 2, label: "番茄地占蔬菜地" }],
      referencePrompt: harder ? "最后的 1/2，是把哪一部分平均分成 2 份？" : "第二个 1/2，是把哪一部分平均分成 2 份？",
      referenceOptions: [{ id: "whole", label: "整块地" }, { id: "vegetable", label: "蔬菜地" }, ...(harder ? [{ id: "tomato", label: "番茄地" }] : [])],
      operations: ["multiply", "add", "divide"],
      // Show known reference regions only, never paint the requested final answer.
      diagram: harder ? { rows: 6, columns: 4, layers: [
        { id: "vegetable", label: "蔬菜地", cells: Array.from({ length: 24 }, (_, i) => i).filter(i => i % 4 < 3) },
        { id: "tomato", label: "番茄地", cells: Array.from({ length: 16 }, (_, i) => i).filter(i => i % 4 < 3) },
      ] } : { rows: 2, columns: 2, layers: [{ id: "vegetable", label: "蔬菜地", cells: [0, 2] }] },
    }, expectedReference: harder ? "tomato" : "vegetable",
    hints: harder ? ["先按整块地、蔬菜地、番茄地的顺序找出三个范围。", "最后的一半只在番茄地里取，先说清它与前两层的关系。", "把每一层占上一层的比例依次联系起来，再检查结果仍然是占整块地的比例。"]
      : ["先沿外框找到整块地，再找到其中的蔬菜地。", "第二个一半只从蔬菜地里面取，不是再取整块地的一半。", "试着把整块地等分成同样大小的小格，再数出蔬菜地里的一半占多少。"],
  });
}

export const practiceSource = (definition: PracticeDefinition) => ({ variantId: definition.variantId, version: definition.version,
  contentSha256: courseContentHash(definition), graderVersion: definition.graderVersion });
export const practiceMathFingerprint = (factors: { numerator: number; denominator: number }[], reference = factors.length === 3 ? "tomato" : "vegetable", operation: "multiply" | "divide" = "multiply") => courseContentHash({ domain: operation === "divide" ? DIVISION_PRACTICE_GRADER_VERSION : PRACTICE_GRADER_VERSION,
  factors: factors.map(f => { const value = reduced(f); return [value.numerator, value.denominator]; }), reference });
export const practiceFingerprint = (definition: PracticeDefinition) => practiceMathFingerprint(definition.task.factors, definition.expectedReference, definition.version === 3 ? "divide" : "multiply");
/** Match the original course's semantic math identity without merging its records. */
export function practiceOriginalVariationFingerprint(definition: PracticeDefinition): string | null {
  if (definition.task.factors.length !== 2) return null;
  const factors = definition.task.factors.map(f => { const value = reduced(f); return [value.numerator, value.denominator]; });
  return courseContentHash({ domain: definition.version === 3 ? "fraction_measurement_division.v1" : "fraction_of_fraction.v1",
    operation: definition.version === 3 ? "total_divided_by_unit" : "part_of_part", wholePortion: factors[0], partPortion: factors[1] });
}
export type PracticeGrade = { status: "correct" | "incorrect"; checks: { reference: "correct" | "incorrect"; representation: "correct" | "incorrect"; value: "correct" | "incorrect" }; feedback: string; graderVersion: typeof PRACTICE_GRADER_VERSION | typeof DIVISION_PRACTICE_GRADER_VERSION };
export function gradePractice(definition: PracticeDefinition, answer: PracticeDraft): PracticeGrade | null {
  if (!answer.referenceId || !answer.operation || !definition.task.referenceOptions.some(o => o.id === answer.referenceId)
    || !/^(0|[1-9]\d{0,2})$/.test(answer.numerator) || !/^[1-9]\d{0,2}$/.test(answer.denominator)
    || definition.version === 3 && answer.denominator !== "1") return null;
  const dividing = definition.version === 3, factors = definition.task.factors;
  const n = dividing ? factors[0]!.numerator * factors[1]!.denominator : factors.reduce((a, f) => a * f.numerator, 1);
  const d = dividing ? factors[0]!.denominator * factors[1]!.numerator : factors.reduce((a, f) => a * f.denominator, 1);
  const checks = { reference: answer.referenceId === definition.expectedReference ? "correct" : "incorrect",
    representation: answer.operation === (dividing ? "divide" : "multiply") ? "correct" : "incorrect",
    value: Number(answer.numerator) * d === Number(answer.denominator) * n ? "correct" : "incorrect" } as PracticeGrade["checks"];
  const correct = Object.values(checks).every(v => v === "correct");
  return { status: correct ? "correct" : "incorrect", checks, graderVersion: definition.graderVersion,
    feedback: dividing ? correct ? "这次提交符合总量、每份量与份数的关系。可以回到原题继续。" : "再检查：用什么量作为一份？总量里包含多少个这样的一份？"
      : correct ? "答对了，你把各层范围联系起来了。可以回到原题继续。" : "再想一想：每个分数对应哪一部分？最后求的部分占最初整体的多少？" };
}

export type PracticeEvent = { step_id: string; kind: string; data: Record<string, unknown>; created_at: Date | string };
type PracticeAttempt = { id: string; practiceId: string; stepId: string; number: number; first: boolean; answer: PracticeDraft;
  grade: Omit<PracticeGrade, "graderVersion">; helpLevel: "I" | "P" | "E" | "unknown"; createdAt: string; draftRevision: number };
type PracticeDelivery = { id: string; helpId: string; ordinal: number | null; level: "P" | "E"; text: string; status: "issued" | "acknowledged";
  source: "reviewed_course" | "model"; createdAt: string; acknowledgedAt: string | null };
export type PracticeState = { id: string; sourceStepId: string; definition: PracticeDefinition;
  draft: { revision: number; answer: PracticeDraft | null }; attempts: PracticeAttempt[]; deliveries: PracticeDelivery[] };

/** Replay append-only scoped events. Original lesson attempts/drafts never enter this reducer. */
export function readPractice(events: PracticeEvent[], currentStepId: string): PracticeState | null {
  let state: PracticeState | null = null;
  for (const e of events) {
    if (e.step_id !== currentStepId) continue;
    const data = e.data;
    if (e.kind === "practice_selected") {
      const definition = practiceDefinitionSchema.parse(data.definition);
      if (courseContentHash(definition) !== data.contentSha256 || typeof data.practiceId !== "string") throw new Error("Invalid reviewed practice snapshot");
      state = { id: data.practiceId, sourceStepId: e.step_id, definition, draft: { revision: 0, answer: null }, attempts: [], deliveries: [] };
    } else if (state && data.practiceId === state.id) {
      if (e.kind === "practice_closed") state = null;
      else if (e.kind === "practice_draft_saved") state.draft = { revision: Number(data.draftRevision), answer: data.answer === null ? null : practiceDraftSchema.parse(data.answer) };
      else if (e.kind === "practice_submitted") state.attempts.push({ id: String(data.attemptId), practiceId: state.id, stepId: e.step_id,
        number: state.attempts.length + 1, first: state.attempts.length === 0, answer: practiceDraftSchema.parse(data.answer),
        grade: data.grade as PracticeAttempt["grade"], helpLevel: data.helpLevel as PracticeAttempt["helpLevel"], createdAt: new Date(e.created_at).toISOString(), draftRevision: Number(data.draftRevision) });
      else if (e.kind === "practice_help_issued") state.deliveries.push({ id: String(data.deliveryId), helpId: String(data.helpId), ordinal: data.ordinal as number | null,
        level: data.level as "P" | "E", text: String(data.text), status: "issued", source: data.source as "reviewed_course" | "model", createdAt: new Date(e.created_at).toISOString(), acknowledgedAt: null });
      else if (e.kind === "practice_help_acknowledged") {
        const delivery = state.deliveries.find(d => d.id === data.deliveryId);
        if (delivery) { delivery.status = "acknowledged"; delivery.acknowledgedAt = new Date(e.created_at).toISOString(); }
      }
    }
  }
  return state;
}

export function publicPractice(state: PracticeState, active: boolean) {
  const last = state.attempts.at(-1), submitted = !!last && last.draftRevision === state.draft.revision && courseContentHash(last.answer) === courseContentHash(state.draft.answer);
  const pending = state.deliveries.some(d => d.status === "issued");
  return { id: state.id, sourceStepId: state.sourceStepId, source: practiceSource(state.definition), direction: state.definition.direction,
    task: state.definition.task, draft: state.draft, attempts: state.attempts.map(({ draftRevision, ...a }) => a), deliveries: state.deliveries,
    capabilities: { canSaveDraft: active, canSubmit: active && state.draft.answer !== null && !pending && !submitted,
      canRequestHelp: active && !pending && state.deliveries.filter(d => d.source === "reviewed_course").length < state.definition.hints.length,
      canClose: active && !pending } };
}
