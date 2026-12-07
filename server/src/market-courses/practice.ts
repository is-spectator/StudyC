import { z } from "zod";
import { courseContentHash } from "../teaching/segment-course-template.js";

export const PRACTICE_GRADER_VERSION = "reviewed-nested-fraction.v1" as const;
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
export const practiceDefinitionSchema = z.object({ version: z.literal(1), variantId: z.string(), graderVersion: z.literal(PRACTICE_GRADER_VERSION),
  direction: z.enum(["easier", "harder"]), task: publicTaskSchema, expectedReference: z.enum(["vegetable", "tomato"]),
  hints: z.array(z.string()).length(3) }).strict();
export type PracticeDefinition = z.infer<typeof practiceDefinitionSchema>;

/** Two code-reviewed variants. No caller or model can supply a task or grading rule. */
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
export const practiceFingerprint = (definition: PracticeDefinition) => courseContentHash({ domain: PRACTICE_GRADER_VERSION,
  factors: definition.task.factors.map(f => [f.numerator, f.denominator]), reference: definition.expectedReference });
export type PracticeGrade = { status: "correct" | "incorrect"; checks: { reference: "correct" | "incorrect"; representation: "correct" | "incorrect"; value: "correct" | "incorrect" }; feedback: string; graderVersion: typeof PRACTICE_GRADER_VERSION };
export function gradePractice(definition: PracticeDefinition, answer: PracticeDraft): PracticeGrade | null {
  if (!answer.referenceId || !answer.operation || !definition.task.referenceOptions.some(o => o.id === answer.referenceId)
    || !/^(0|[1-9]\d{0,2})$/.test(answer.numerator) || !/^[1-9]\d{0,2}$/.test(answer.denominator)) return null;
  const n = definition.task.factors.reduce((a, f) => a * f.numerator, 1), d = definition.task.factors.reduce((a, f) => a * f.denominator, 1);
  const checks = { reference: answer.referenceId === definition.expectedReference ? "correct" : "incorrect",
    representation: answer.operation === "multiply" ? "correct" : "incorrect",
    value: Number(answer.numerator) * d === Number(answer.denominator) * n ? "correct" : "incorrect" } as PracticeGrade["checks"];
  const correct = Object.values(checks).every(v => v === "correct");
  return { status: correct ? "correct" : "incorrect", checks, graderVersion: PRACTICE_GRADER_VERSION,
    feedback: correct ? "答对了，你把各层范围联系起来了。可以回到原题继续。" : "再想一想：每个分数说的是哪一块地？最后求的部分占整块地的多少？" };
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
