import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { fractionTaskFingerprints, gradeFractionTask } from "../src/market-courses/grader.js";
import {
  compilePractice, practiceFingerprint, practiceOriginalVariationFingerprint, practiceSource, reviewedPractice,
} from "../src/market-courses/practice.js";
import * as catalogue from "../src/pa/pool-catalogue.js";
import { gradePaQuestion, inspectPaPool, loadPaPool, type PaPoolHistory } from "../src/pa/pool.js";

const sources = await catalogue.readPaPoolSources();
const candidate = () => JSON.parse(readFileSync(new URL("../pa-content/measurement-v1.json", import.meta.url), "utf8"));
const contentSha256 = "7f28923b7e70bb0e52f441167c98436af97f3728b8b09775c77b80a829940d44";
const review = { version: 1, reviewId: "test-only", status: "approved", contentSha256 } as const;
const empty: PaPoolHistory = { seen: [], issued: [], reserved: [], practices: [] };
const none = { followup: null, today: null };
const transfer = sources.classroom.tasks[2];
const answer = (numerator: string) => ({ kind: "formula_fraction", operation: "divide", numerator, denominator: "1" });
const fraction = (numerator: number, denominator: number) => ({ numerator, denominator });
const flour = compilePractice({
  version: 1, mathOperation: "divide", measurementUnit: "升", wholeLabel: "豆浆", partLabels: ["豆浆总量", "每瓶容量"],
  factors: [fraction(10, 12), fraction(1, 12)], focus: "transfer", support: "standard", reason: "换一种材料。",
}, "adapt", "divide");

// Only the source boundary is mocked. Real catalogue, approval, comparison and grading checks still run.
const mockSources = (overrides: Partial<typeof sources>) =>
  vi.spyOn(catalogue, "readPaPoolSources").mockResolvedValueOnce({ ...sources, review, ...overrides });
afterEach(() => vi.restoreAllMocks());

it("keeps the signed-off source separate from candidate content and defaults to no allocation", async () => {
  const pool = await loadPaPool();
  expect(pool).toMatchObject({ status: "pending", contentSha256 });
  expect(pool.select(empty)).toEqual(none);
  expect(() => inspectPaPool({ ...candidate(), review })).toThrow();
  mockSources({ review: { ...review, reviewId: "  " } });
  await expect(loadPaPool()).rejects.toThrow();
  const changed = candidate();
  changed.todayOrder.reverse();
  mockSources({ candidate: changed });
  await expect(loadPaPool()).rejects.toThrow("pa_pool_review_mismatch");
});

it("orders the four candidates as planned and grades all four using the classroom contract", async () => {
  mockSources({});
  const pool = await loadPaPool();
  const { followup, today } = pool.select(empty);
  expect(followup).toMatchObject({ id: "flour-bags", expectedGroups: 10, wholePortion: fraction(5, 6), partPortion: fraction(1, 12) });
  expect(today).toMatchObject({ id: "juice-bottles", expectedGroups: 5, wholePortion: fraction(5, 8), partPortion: fraction(1, 8) });
  const later = pool.select({ ...empty, issued: [today!.variationFingerprint], reserved: [followup!.variationFingerprint] });
  expect(later.followup).toMatchObject({ id: "rice-bags", expectedGroups: 9, wholePortion: fraction(3, 4), partPortion: fraction(1, 12) });
  expect(later.today).toMatchObject({ id: "milk-bottles", expectedGroups: 7, wholePortion: fraction(7, 8), partPortion: fraction(1, 8) });
  for (const q of [today!, followup!, later.followup!, later.today!]) {
    const submission = answer(String(q.expectedGroups));
    const original = { ...transfer, partPortion: q.partPortion, wholePortion: q.wholePortion };
    expect(gradePaQuestion(q, submission)).toEqual(gradeFractionTask(original, submission));
    expect(gradePaQuestion(q, submission)).toMatchObject({ status: "correct", variationFingerprint: q.variationFingerprint });
  }
});

it("protects the delayed round first, excludes prior issues and reservations, and exhausts without reuse", async () => {
  mockSources({});
  const pool = await loadPaPool();
  const hashes = inspectPaPool(candidate()).questions.map(q => q.variationFingerprint);
  for (let mask = 0; mask < 16; mask++) {
    const seen = hashes.filter((_, n) => mask & (1 << n));
    const result = pool.select({ ...empty, seen });
    const ids = [result.followup, result.today].flatMap(q => q ? [q.variationFingerprint] : []);
    expect(new Set(ids).size).toBe(Math.min(2, 4 - seen.length));
    expect(ids.some(fp => seen.includes(fp))).toBe(false);
    if (seen.length === 3) {
      expect(result.followup).not.toBeNull();
      expect(result.today).toBeNull();
    }
  }
  const followup = pool.select(empty, "followup");
  expect(followup.today).toBeNull();
  const reserved = [followup.followup!.variationFingerprint];
  const mode = { todayAfter: reserved[0]! };
  expect(() => pool.select(empty, mode)).toThrow("pa_followup_not_reserved");
  expect(pool.select({ ...empty, reserved }, mode)).toMatchObject({ followup: null, today: { id: "juice-bottles" } });
  expect(pool.select({ ...empty, seen: hashes.slice(1, 3) }).followup?.id).toBe("milk-bottles");
  expect(pool.select({ ...empty, reserved, issued: hashes.slice(2), seen: [hashes[0]!] })).toEqual(none);
});

it("treats new IDs, equivalent notation, other objects and other units as the same mathematics", async () => {
  const other = candidate();
  const original = inspectPaPool(other).questions[1]!;
  Object.assign(other.questions[1], {
    id: "other-bottles", material: "牛奶", measurementUnit: "升", groupLabel: "瓶",
    wholePortion: fraction(10, 12), difficulty: "same_denominator",
    prompt: "有 10/12 升牛奶，每瓶装 1/12 升，恰好装完。可以装多少瓶？",
  });
  other.followupOrder[0] = other.todayOrder[3] = "other-bottles";
  const renamed = inspectPaPool(other).questions[1]!;
  expect(renamed.variationFingerprint).toBe(original.variationFingerprint);
  mockSources({});
  const pool = await loadPaPool();
  expect(pool.select({ ...empty, seen: [renamed.variationFingerprint] }).followup?.id).toBe("rice-bags");
  other.questions.push(candidate().questions[1]);
  other.followupOrder.push(original.id);
  other.todayOrder.push(original.id);
  expect(() => inspectPaPool(other)).toThrow("pa_question_duplicate");
});

it("blocks all classroom tasks, the teaching example and every PA-03 lesson item before playback", async () => {
  const pairs = [[3, 4, 8, 6], [2, 3, 6, 4], [3, 5, 10, 6], [2, 5, 5, 2], [3, 8, 8, 3], [4, 5, 10, 8], [4, 9, 9, 4]] as const;
  const synthetic = candidate();
  synthetic.questions = pairs.map(([n, d, size, groups], i) => ({
    ...synthetic.questions[0], id: `variant-${i}`,
    prompt: `有 ${n}/${d} 升果汁，每瓶装 1/${size} 升，恰好装完。可以装多少瓶？`,
    wholePortion: fraction(n, d), partPortion: fraction(1, size), expectedGroups: groups,
    difficulty: d === size ? "same_denominator" : "different_denominators",
  }));
  synthetic.followupOrder = synthetic.todayOrder = pairs.map((_, i) => `variant-${i}`);
  const inspected = inspectPaPool(synthetic);
  mockSources({ candidate: synthetic, review: { ...review, contentSha256: inspected.contentSha256 } });
  const pool = await loadPaPool();
  const hashes = inspected.questions.map(q => q.variationFingerprint);
  expect(pool.fixed).toEqual({ classroom: hashes.slice(0, 3), example: hashes[0], lesson: hashes.slice(3) });
  expect(pool.select(empty)).toEqual(none);
  mockSources({ lesson: { questions: [] } });
  await expect(loadPaPool()).rejects.toThrow();
});

it("matches real practice definitions, mapped variations and legacy-only hashes in their own domains", async () => {
  mockSources({});
  const pool = await loadPaPool();
  const practice = practiceFingerprint(flour);
  const mapped = practiceOriginalVariationFingerprint(flour)!;
  expect(mapped).toBe(pool.select(empty).followup!.variationFingerprint);
  expect(mapped).not.toBe(practice);
  expect(practice).toBe("53841c59e38527d5bb08b30c3e9d26a54a9145ba5b08325cf381c9b3bc2327ed");
  for (const event of [
    { definition: flour, contentSha256: practiceSource(flour).contentSha256 },
    { originalVariationFingerprint: mapped },
    { originalVariationFingerprint: mapped, practiceFingerprint: practice },
    { practiceFingerprint: practice },
  ]) expect(pool.select({ ...empty, practices: [event] }).followup?.id).toBe("rice-bags");
  for (const event of [
    { definition: reviewedPractice("harder"), originalVariationFingerprint: null },
    { practiceFingerprint: mapped },
    { originalVariationFingerprint: practice },
  ]) expect(pool.select({ ...empty, practices: [event] }).followup?.id).toBe("flour-bags");
  expect(pool.select({ ...empty, practices: [{ practiceFingerprint: practice }],
    reserved: [pool.select(empty).today!.variationFingerprint] }).today?.id).toBe("milk-bottles");
});

it("fails closed on malformed history and contradictory modern and legacy evidence", async () => {
  mockSources({});
  const pool = await loadPaPool();
  for (const item of [
    {}, { practiceFingerprint: "unrecognized" }, { definition: flour, contentSha256 },
    { definition: flour, practiceFingerprint: contentSha256 },
    { definition: flour, originalVariationFingerprint: contentSha256 },
    { practiceFingerprint: practiceFingerprint(flour), originalVariationFingerprint: contentSha256 },
  ]) expect(() => pool.select({ ...empty, practices: [item] })).toThrow();
  expect(() => pool.select({ ...empty, issued: ["unknown"] })).toThrow();
});

it("rejects missing or repeated entries and invalid order, version, retirement or target", () => {
  const input = candidate();
  for (const change of [
    { version: 2 }, { targetId: "other" }, { retireOn: [] }, { questions: [] },
    { questions: [input.questions[0], ...input.questions] },
    { todayOrder: input.todayOrder.slice(1) }, { followupOrder: [...input.followupOrder.slice(1), "missing"] },
    { followupOrder: [...input.followupOrder.slice(1), input.followupOrder[1]] },
  ]) expect(() => inspectPaPool({ ...input, ...change })).toThrow();
});

it("rejects mismatched quantities, units, scales and invalid arithmetic before allocation", () => {
  for (const patch of [
    { groupLabel: "袋" }, { measurementUnit: "千克" }, { material: "面粉" },
    { prompt: "有 5/8 升果汁，每瓶装 1/8 千克，恰好装完。可以装多少瓶？" },
    { difficulty: "different_denominators" }, { expectedGroups: 1 }, { expectedGroups: 13 }, { expectedGroups: 4 },
    { wholePortion: fraction(8, 8) }, { partPortion: fraction(0, 8) }, { wholePortion: fraction(-1, 8) },
  ]) {
    const input = candidate();
    Object.assign(input.questions[0], patch);
    expect(() => inspectPaPool(input)).toThrow();
  }
  const invalid = candidate();
  Object.assign(invalid.questions[0], { partPortion: fraction(2, 8), prompt: "有 5/8 升果汁，每瓶装 2/8 升，恰好装完。可以装多少瓶？" });
  expect(() => inspectPaPool(invalid)).toThrow("pa_question_answer");
  Object.assign(invalid.questions[0], {
    wholePortion: fraction(3, 6), partPortion: fraction(1, 10), difficulty: "different_denominators",
    prompt: "有 3/6 升果汁，每瓶装 1/10 升，恰好装完。可以装多少瓶？",
  });
  expect(() => inspectPaPool(invalid)).toThrow("pa_question_scale");
});

it("uses the classroom grader for errors, corrections and incomplete submissions without consuming a first answer", async () => {
  mockSources({});
  const q = (await loadPaPool()).select(empty).followup!;
  const task = { ...transfer, wholePortion: q.wholePortion, partPortion: q.partPortion };
  expect(fractionTaskFingerprints(task).variationFingerprint).toBe(q.variationFingerprint);
  const correct = answer("10");
  for (const operation of ["add", "multiply"]) {
    const wrong = { ...correct, operation };
    expect(gradePaQuestion(q, wrong)).toEqual(gradeFractionTask(task, wrong));
    expect(gradePaQuestion(q, wrong)).toMatchObject({
      status: "incorrect", recordAttempt: true, advanceAllowed: false, checks: { representation: "incorrect", value: "correct" },
    });
  }
  expect(gradePaQuestion(q, answer("9"))).toMatchObject({ checks: { representation: "correct", value: "incorrect" } });
  for (const invalid of [
    { operation: "" }, { operation: undefined }, { operation: null }, { numerator: "" }, { numerator: "1000" }, { numerator: 10 },
    { denominator: 1 }, { denominator: "01" }, { denominator: "2" }, { denominator: undefined }, { helpLevel: "I" },
  ]) {
    const attempt = { ...correct, ...invalid };
    expect(gradePaQuestion(q, attempt)).toEqual(gradeFractionTask(task, attempt));
    expect(gradePaQuestion(q, attempt)).toMatchObject({ status: "invalid", recordAttempt: false });
  }
});

it("isolates selected copies and continues grading the stored snapshot after withdrawal", async () => {
  mockSources({});
  const pool = await loadPaPool();
  const chosen = pool.select(empty).followup!;
  const snapshot = JSON.parse(JSON.stringify(chosen));
  chosen.wholePortion.numerator = 1;
  pool.fixed.classroom.push(chosen.variationFingerprint);
  expect(pool.select(empty).followup).toEqual(snapshot);
  mockSources({ review: { ...review, status: "retired" } });
  expect((await loadPaPool()).select(empty)).toEqual(none);
  expect(gradePaQuestion(snapshot, answer("10"))).toMatchObject({ status: "correct" });
  for (const patch of [{ version: 2 }, { graderVersion: "other" }, { variationFingerprint: contentSha256 }, { expectedGroups: 9 }])
    expect(() => gradePaQuestion({ ...snapshot, ...patch }, answer("10"))).toThrow();
});
