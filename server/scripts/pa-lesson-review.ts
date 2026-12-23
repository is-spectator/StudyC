import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

// This is a check of one frozen supplement, not a general lesson-import API.
const pair = z.object({ expression: z.string(), answer: z.string() });
const roles = ["example", "exercise1", "exercise2", "review"] as const;
const report = z.strictObject({
  ok: z.literal(true), type: z.literal("fraction-course"), mode: z.literal("teach"),
  total: z.literal(1), ready: z.literal(1),
  counts: z.strictObject({ review: z.literal(0), teach: z.literal(1) }),
  items: z.tuple([z.strictObject({
    index: z.literal(1), page: z.literal(1), number: z.literal("1"), status: z.literal("teach"), result: z.literal("4"),
  })]),
  audio: z.strictObject({
    provider: z.literal("bailian"), mode: z.literal("sponsored"), clips: z.literal(12),
    unique: z.literal(8), characters: z.literal(168), embedded: z.literal(false),
  }),
  output: z.null(),
});

export function checkedJson(result: { status: number | null; signal: string | null; error?: Error; stdout: string }): unknown {
  // The CLI can emit a partial report even on exit 2. Never recover it as a success.
  if (result.error || result.signal || result.status !== 0) throw new Error("compiler_failed");
  try { return JSON.parse(result.stdout); } catch { throw new Error("compiler_invalid_json"); }
}

export function extractQuestions(cli: unknown, compiled: unknown) {
  const { ok, output, audio, ...summary } = report.parse(cli);
  const { report: second, data } = z.object({
    report: z.unknown(),
    data: z.object({
      type: z.literal("fraction-course"), readonly: z.literal(true),
      questions: z.tuple([z.object({ lesson: z.object({
        fraction: pair,
        course: z.object({ example: pair, exercises: z.tuple([pair, pair]) }),
      }) })]),
    }),
  }).parse(compiled);
  if (!isDeepStrictEqual(summary, second)) throw new Error("compiler_reports_disagree");
  const { course, fraction } = data.questions[0].lesson;
  return [course.example, ...course.exercises, fraction].map((item, i) => ({ role: roles[i]!, ...item }));
}

export function reviewLesson(rawPlan: unknown, cli: unknown, questions: unknown) {
  const expression = z.string();
  const { modules: [module], questions: [original] } = z.object({
    type: z.literal("fraction-course"), mode: z.literal("teach"),
    modules: z.tuple([z.object({
      questionIndexes: z.tuple([z.literal(1)]), example: expression,
      exercises: z.tuple([z.object({ expression }), z.object({ expression })]),
    })]),
    questions: z.tuple([z.strictObject({ page: z.literal(1), number: z.literal(1), expression })]),
  }).parse(rawPlan);
  const expressions = [module.example, ...module.exercises.map(e => e.expression), original.expression];
  const expected = expressions.map((value, i) => {
    // Independent check for positive, one-step, exact measurement divisions.
    const match = /^([1-9]\d?)\/([1-9]\d?)÷([1-9]\d?)\/([1-9]\d?)$/.exec(value);
    if (!match) throw new Error("unexpected_expression");
    const a = Number(match[1]), b = Number(match[2]), c = Number(match[3]), d = Number(match[4]);
    const quotient = (a * d) / (b * c);
    if (a >= b || c >= d || quotient !== [2, 3, 8, 4][i]) throw new Error("incorrect_division");
    return { role: roles[i]!, expression: value, answer: String(quotient) };
  });
  if (!isDeepStrictEqual(expected, questions)) throw new Error("questions_disagree");
  return { report: report.parse(cli), questions: expected };
}
