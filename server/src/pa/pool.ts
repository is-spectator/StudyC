import { z } from "zod";
import { FRACTION_GRADER_VERSION, sha256Schema, type FractionTask, type ReviewedCoursePackage } from "../market-courses/contracts.js";
import { fractionTaskFingerprints, gradeFractionTask } from "../market-courses/grader.js";
import {
  practiceDefinitionSchema, practiceFingerprint, practiceMathFingerprint,
  practiceOriginalVariationFingerprint, practiceSource,
} from "../market-courses/practice.js";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { poolReviewSchema, readPaPoolSources } from "./pool-catalogue.js";

const target = z.literal("measurement-division-transfer");
const id = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const fraction = z.strictObject({ numerator: z.int().min(1).max(11), denominator: z.int().min(2).max(12) })
  .refine(f => f.numerator < f.denominator);
const questionSchema = z.strictObject({
  id, prompt: z.string().min(1).max(200), material: z.enum(["果汁", "牛奶", "面粉", "大米"]),
  measurementUnit: z.enum(["升", "千克"]), groupLabel: z.enum(["瓶", "袋"]),
  wholePortion: fraction, partPortion: fraction, expectedGroups: z.int().min(2).max(12),
  difficulty: z.enum(["same_denominator", "different_denominators"]),
});
const order = z.array(id).min(1).max(64);
const manifestSchema = z.strictObject({
  version: z.literal(1), targetId: target, retireOn: z.tuple([z.literal("review_revoked"), z.literal("superseded")]),
  followupOrder: order, todayOrder: order, questions: z.array(questionSchema).min(1).max(64),
});
const snapshotSchema = questionSchema.extend({
  version: z.literal(1), targetId: target, variationFingerprint: sha256Schema,
  graderVersion: z.literal(FRACTION_GRADER_VERSION),
});
type Question = z.infer<typeof questionSchema>;
export type PaQuestionSnapshot = z.infer<typeof snapshotSchema>;
type Formula = Extract<FractionTask, { kind: "formula_fraction" }>;

function formula(q: Question): Formula {
  return {
    id: q.id, title: "再试一道", prompt: q.prompt, wholePortion: q.wholePortion, partPortion: q.partPortion,
    mathOperation: "divide", kind: "formula_fraction", advancePolicy: "correct_current_submission",
    operations: ["add", "multiply", "divide"],
    targets: [{ knowledgeId: "math-6a-u03-03", criterionId: target.value, use: "scored", checks: ["representation", "value"] }],
    hints: [
      { ordinal: 1, evidenceLevel: "P", text: "想一想，题目问的是总量、每份量，还是份数？" },
      { ordinal: 2, evidenceLevel: "P", text: "找出总量和每份量，看看它们的单位是否相同。" },
      { ordinal: 3, evidenceLevel: "P", text: "把两个量换成相同的小单位，再比较总量里有几个这样的每份量。" },
    ],
  };
}

const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
const print = (v: Question["wholePortion"]) => `${v.numerator}/${v.denominator}`;
function checkQuestion(q: Question) {
  const { wholePortion: total, partPortion: part } = q;
  const [unit, group] = q.material === "果汁" || q.material === "牛奶" ? ["升", "瓶"] : ["千克", "袋"];
  const prompt = `有 ${print(total)} ${unit}${q.material}，每${group}装 ${print(part)} ${unit}，恰好装完。可以装多少${group}？`;
  if (q.measurementUnit !== unit || q.groupLabel !== group || q.prompt !== prompt) throw Error("pa_question_context");
  const a = total.denominator, b = part.denominator;
  if (a * b / gcd(a, b) > 12 || (a === b) !== (q.difficulty === "same_denominator")) throw Error("pa_question_scale");
  // An integer answer in the declared range must be accepted by the original grader.
  const task = formula(q);
  const grade = gradeFractionTask(task, {
    kind: "formula_fraction", operation: "divide", numerator: String(q.expectedGroups), denominator: "1",
  });
  if (grade.status !== "correct") throw Error("pa_question_answer");
  return grade.variationFingerprint;
}

/** Editorial preview only. Neither a candidate nor a hash returned here grants allocation rights. */
export function inspectPaPool(raw: unknown) {
  const manifest = manifestSchema.parse(raw);
  const { version, targetId } = manifest;
  const ids = new Set(manifest.questions.map(q => q.id));
  for (const preference of [manifest.followupOrder, manifest.todayOrder]) {
    if (ids.size !== manifest.questions.length || preference.length !== ids.size ||
        new Set(preference).size !== ids.size || preference.some(key => !ids.has(key))) throw Error("pa_question_order");
  }
  const questions = manifest.questions.map(q => ({
    ...q, version, targetId, graderVersion: FRACTION_GRADER_VERSION, variationFingerprint: checkQuestion(q),
  }));
  if (new Set(questions.map(q => q.variationFingerprint)).size !== questions.length) throw Error("pa_question_duplicate");
  return { questions, contentSha256: courseContentHash(manifest),
    followupOrder: manifest.followupOrder, todayOrder: manifest.todayOrder };
}

/** Replay from a server-owned frozen row, including after retirement. Never accept a task in an HTTP submission. */
export function gradePaQuestion(snapshot: PaQuestionSnapshot, answer: unknown) {
  const question = snapshotSchema.parse(snapshot);
  if (checkQuestion(question) !== question.variationFingerprint) throw Error("pa_question_snapshot");
  return gradeFractionTask(formula(question), answer);
}

const expression = z.string().regex(/^[1-9]\d?\/[1-9]\d?÷[1-9]\d?\/[1-9]\d?$/u);
function lessonItem(role: string) {
  return z.object({ role: z.literal(role), expression });
}
const lessonSchema = z.object({ questions: z.tuple([
  lessonItem("example"), lessonItem("exercise1"), lessonItem("exercise2"), lessonItem("review"),
]) });
function fractionFromText(value: string) {
  const [numerator, denominator] = value.split("/").map(Number);
  return fraction.parse({ numerator, denominator });
}

/** Block the full classroom and lesson before any presentation, independent of activation or progress. */
function fixedExclusions(classroom: ReviewedCoursePackage, rawLesson: unknown) {
  const transfer = classroom.tasks[2];
  const variation = (task: FractionTask) => fractionTaskFingerprints(task).variationFingerprint;
  return {
    classroom: classroom.tasks.map(variation),
    example: variation({ ...transfer, ...classroom.teaching.example }),
    lesson: lessonSchema.parse(rawLesson).questions.map(item => {
      const [whole, part] = item.expression.split("÷");
      return variation({ ...transfer, wholePortion: fractionFromText(whole!), partPortion: fractionFromText(part!) });
    }),
  };
}

// Accept the stored event.data projection. Some historical events only retain practiceFingerprint.
const practiceEvidence = z.object({
  definition: practiceDefinitionSchema.optional(), contentSha256: sha256Schema.optional(),
  originalVariationFingerprint: sha256Schema.nullable().optional(), practiceFingerprint: sha256Schema.optional(),
}).refine(e => Boolean(e.definition || e.originalVariationFingerprint || e.practiceFingerprint));
const historySchema = z.strictObject({
  seen: z.array(sha256Schema), reserved: z.array(sha256Schema), issued: z.array(sha256Schema),
  practices: z.array(practiceEvidence),
});
export type PaPoolHistory = z.infer<typeof historySchema>;

function practiceVariation(event: PaPoolHistory["practices"][number], legacy: Map<string, string>) {
  const { definition, originalVariationFingerprint: original, practiceFingerprint: dynamic } = event;
  if (definition) {
    const variation = practiceOriginalVariationFingerprint(definition);
    if ((event.contentSha256 && event.contentSha256 !== practiceSource(definition).contentSha256)
      || (dynamic && dynamic !== practiceFingerprint(definition)) || (original && original !== variation))
      throw Error("pa_practice_evidence_mismatch");
    return variation;
  }
  // Compare like with like. No digest can be inverted, so index the bounded candidate set in the old domain.
  const mapped = dynamic && legacy.get(dynamic);
  if (original && mapped && original !== mapped) throw Error("pa_practice_evidence_mismatch");
  return original ?? mapped;
}

type Mode = "both" | "followup" | { todayAfter: string };
export type PaSelection = { followup: PaQuestionSnapshot | null; today: PaQuestionSnapshot | null };

/** Load once per release. The returned selector reads only its private catalogue and caller-supplied
 * learner history. It never consumes a reservation. PA-12 handles ownership, expiry and transactions. */
export async function loadPaPool() {
  const sources = await readPaPoolSources();
  const inspected = inspectPaPool(sources.candidate);
  const review = poolReviewSchema.nullable().parse(sources.review);
  if (review && review.contentSha256 !== inspected.contentSha256) throw Error("pa_pool_review_mismatch");
  const fixed = fixedExclusions(sources.classroom, sources.lesson);
  const blocked = [...fixed.classroom, fixed.example, ...fixed.lesson];
  const byId = new Map(inspected.questions.map(q => [q.id, q]));
  const legacy = new Map(inspected.questions.map(q => [
    practiceMathFingerprint([q.wholePortion, q.partPortion], "vegetable", "divide"), q.variationFingerprint,
  ]));

  function select(history: PaPoolHistory, mode: Mode = "both"): PaSelection {
    if (review?.status !== "approved") return { followup: null, today: null };
    const { seen, reserved, issued, practices } = historySchema.parse(history);
    const excluded = new Set([...blocked, ...seen, ...reserved, ...issued]);
    for (const event of practices) {
      const variation = practiceVariation(event, legacy);
      if (variation) excluded.add(variation);
    }
    function pick(preference: string[]) {
      for (const key of preference) {
        const question = byId.get(key)!;
        if (excluded.has(question.variationFingerprint)) continue;
        excluded.add(question.variationFingerprint);
        return structuredClone(question);
      }
      return null;
    }
    // A later request for just today's exercise must identify the prior reservation in this history.
    const todayOnly = typeof mode === "object";
    if (todayOnly && !reserved.includes(mode.todayAfter)) throw Error("pa_followup_not_reserved");
    const followup = todayOnly ? null : pick(inspected.followupOrder);
    const today = mode === "followup" ? null : pick(inspected.todayOrder);
    return { followup, today };
  }
  return { status: review?.status ?? "pending", contentSha256: inspected.contentSha256, fixed, select };
}
