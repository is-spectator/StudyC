import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { listReviewedMarketCourses } from "../src/market-courses/catalogue.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import { NativeOpenMaicClassrooms } from "../src/services/native-openmaic-classrooms.js";

type View = Awaited<ReturnType<ReviewedMarketClassroomService["get"]>>;
let db: Db, service: ReviewedMarketClassroomService, native: NativeOpenMaicClassrooms, user: string, other: string;
let source: { kind: "reviewed_market_course"; courseId: string; releaseId: string; version: number; contentSha256: string };
const garden = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1, contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" };
beforeAll(async () => {
  db = await openTestDb(); service = new ReviewedMarketClassroomService(db); native = new NativeOpenMaicClassrooms(service);
  const course = (await listReviewedMarketCourses()).find(c => c.id === "fraction-bottles")!;
  source = { kind: "reviewed_market_course", courseId: course.id, releaseId: course.releaseId, version: course.version, contentSha256: course.contentSha256 };
}, 30000);
beforeEach(async () => { vi.stubEnv("STUDYC_NATIVE_ORIGIN", "http://127.0.0.1:3312"); const rows = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id"); user = rows[0]!.id; other = rows[1]!.id; });
afterAll(async () => { vi.unstubAllEnvs(); await db.close(); });
const start = () => service.start(user, { clientRequestId: randomUUID(), source });
const base = (s: View) => ({ clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep?.id ?? "fraction-bottles:report" });
const act = async (s: View, action: string, extra: Record<string, unknown> = {}) => (await service.act(user, s.id, { ...base(s), action, ...extra })).session;
async function submit(s: View, answer: unknown) { s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer }); return act(s, "submit", { draftRevision: s.draft.revision, answer, adultHelp: "none" }); }
async function practice() { let s = await act((await start()).session, "next"); s = await submit(s, { kind: "reference_choice", choiceId: "base" }); s = await act(s, "next"); return act(s, "next"); }
const proposal = { version: 1, mathOperation: "divide", measurementUnit: "升", wholeLabel: "果汁", partLabels: ["果汁总量", "每瓶容量"], factors: [{ numerator: 5, denominator: 6 }, { numerator: 1, denominator: 12 }], focus: "reference", support: "standard", reason: "增加共同刻度负担，同时保留每份量检查。" };

it("creates an independent second course with native assets while preserving existing garden progress and owner boundaries", async () => {
  const original = (await service.start(user, { clientRequestId: randomUUID(), source: garden })).session;
  const first = await start(), s = first.session;
  expect(s.id).not.toBe(original.id); expect(s.stepIndex).toBe(0); expect(s.progress.submissionCount).toBe(0); expect(s.learnerCardVersion).toBeNull();
  expect((await start()).session).toEqual(s); expect(await service.get(user, original.id)).toEqual(original);
  expect((await service.list(user)).items.map(item => item.courseId).sort()).toEqual(["fraction-bottles", "fraction-garden"]);
  await expect(service.get(other, s.id)).rejects.toMatchObject({ code: "not_found" });
  const player = await native.player(user, s.id);
  expect(player.scenes[0].content.type).toBe("interactive"); expect(player.scenes[0].content.html).toContain("studyc.openmaic.lesson.v1");
  expect(player.stage.name).toBe(s.title); expect(player.scenes[0].content.html).not.toContain("一半的菜地");
  await expect(native.player(other, s.id)).rejects.toMatchObject({ code: "not_found" });
  const context = await service.getAiContext(user, s.id);
  expect(context.practiceMathOperation).toBe("divide"); expect(context.practiceGeneration).not.toHaveProperty("demonstratedExample");
});

it("keeps first errors, chooses support, grades bottle capacity and division transfer, then completes and reloads", async () => {
  let s = await act((await start()).session, "next");
  s = await submit(s, { kind: "reference_choice", choiceId: "whole" }); expect(s.attempts[0]?.grade.status).toBe("incorrect");
  s = await act(s, "next"); expect(s.adaptation.path).toBe("supplement");
  expect(s.currentStep?.teaching).toMatchObject({ example: { mathOperation: "divide" } });
  s = await act(s, "next"); expect(s.currentStep?.task).toMatchObject({ mathOperation: "divide" });
  const hiddenFraction = { kind: "area_fraction", figureId: "A", numerator: "8", denominator: "2" };
  s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer: hiddenFraction });
  expect(await service.get(user, s.id)).toEqual(s);
  await expect(act(s, "submit", { draftRevision: s.draft.revision, answer: hiddenFraction })).rejects.toMatchObject({ code: "invalid_input" });
  expect((await service.get(user, s.id)).attempts).toEqual([]);
  s = await submit(s, { kind: "area_fraction", figureId: "B", numerator: "4", denominator: "1" });
  expect(s.attempts[0]).toMatchObject({ first: true, grade: { status: "incorrect", checks: { representation: "incorrect", value: "correct" } } });
  s = await submit(s, { kind: "area_fraction", figureId: "A", numerator: "4", denominator: "1" }); expect(s.attempts).toHaveLength(2); expect(s.capabilities.canNext).toBe(true);
  s = await act(s, "pause"); expect(await new ReviewedMarketClassroomService(db).get(user, s.id)).toEqual(s); s = await act(s, "resume");
  s = await act(s, "next"); s = await submit(s, { kind: "formula_fraction", operation: "multiply", numerator: "6", denominator: "1" }); expect(s.capabilities.canNext).toBe(false);
  s = await submit(s, { kind: "formula_fraction", operation: "divide", numerator: "6", denominator: "1" }); expect(s.capabilities.canNext).toBe(true);
  s = await act(s, "next"); s = await act(s, "finish"); expect(s.status).toBe("completed"); expect(s.stepIndex).toBe(6); expect(s.progress.submissionCount).toBe(5);
  expect(await service.get(user, s.id)).toEqual(s); expect((await service.list(user)).items[0]?.status).toBe("completed");
});

it("uses dynamic division across chat context, canvas, grading, retry and original-progress restoration", async () => {
  let s = await practice(); const original = s;
  const before = await service.getAiContext(user, s.id);
  expect(before.practiceGeneration).toMatchObject({ demonstratedExample: { novelPracticeAllowed: false, factors: [{ numerator: 3, denominator: 4 }, { numerator: 1, denominator: 8 }] } });
  for (const factors of [[{ numerator: 3, denominator: 4 }, { numerator: 1, denominator: 8 }], [{ numerator: 6, denominator: 8 }, { numerator: 1, denominator: 8 }]])
    await expect(service.selectPractice(user, s.id, { ...base(s), direction: "adapt", practiceId: null, draftRevision: null, proposal: { ...proposal, factors } })).rejects.toMatchObject({ code: "invalid_practice_proposal", issues: [{ code: "worked_example_reuse" }] });
  expect(await service.get(user, s.id)).toEqual(s);
  const input = { ...base(s), direction: "harder", practiceId: null, draftRevision: null, proposal };
  const first = await service.selectPractice(user, s.id, input); s = first.session;
  expect(s.practice).toMatchObject({ source: { version: 3, graderVersion: "reviewed-division-fraction.v1" }, task: { mathOperation: "divide", measurementUnit: "升" } });
  expect((await service.selectPractice(user, s.id, input)).receipt).toEqual(first.receipt);
  expect(await service.get(user, s.id)).toEqual(s);
  const context = await service.getAiContext(user, s.id); expect(context).toMatchObject({ practiceMathOperation: "divide", practiceGeneration: { scope: "fraction_measurement_division", available: true }, step: { task: { mathOperation: "divide" } } });
  const answer = { kind: "nested_fraction", referenceId: "vegetable", operation: "multiply", numerator: "10", denominator: "1" };
  const pbase = () => ({ practiceId: s.practice!.id, draftRevision: s.practice!.draft.revision });
  const incomplete = { ...answer, numerator: "" };
  s = await act(s, "practice_save_draft", { ...pbase(), answer: incomplete });
  await expect(act(s, "practice_submit", { ...pbase(), answer: incomplete })).rejects.toMatchObject({ code: "invalid_input", message: "请选择每份量和运算关系，并填写 0–999 的整数份数。" });
  const hiddenDivisionFraction = { ...answer, operation: "divide", numerator: "20", denominator: "2" };
  s = await act(s, "practice_save_draft", { ...pbase(), answer: hiddenDivisionFraction });
  await expect(act(s, "practice_submit", { ...pbase(), answer: hiddenDivisionFraction })).rejects.toMatchObject({ code: "invalid_input" });
  expect((await service.get(user, s.id)).practice!.attempts).toEqual([]);
  s = await act(s, "practice_save_draft", { ...pbase(), answer }); s = await act(s, "practice_submit", { ...pbase(), answer, adultHelp: "none" });
  expect(s.practice!.attempts[0]).toMatchObject({ grade: { status: "incorrect", checks: { representation: "incorrect", value: "correct" } } });
  const right = { ...answer, operation: "divide" }; s = await act(s, "practice_save_draft", { ...pbase(), answer: right }); s = await act(s, "practice_submit", { ...pbase(), answer: right, adultHelp: "none" });
  expect(s.practice!.attempts[1]?.grade.status).toBe("correct");
  await expect(service.selectPractice(user, s.id, { ...base(s), direction: "adapt", ...pbase(), proposal: { ...proposal, mathOperation: undefined, measurementUnit: undefined } })).rejects.toMatchObject({ code: "invalid_practice_proposal" });
  expect(await service.get(user, s.id)).toEqual(s);
  s = (await service.selectPractice(user, s.id, { ...base(s), direction: "original", ...pbase() })).session;
  expect(s.practice).toBeNull(); expect(s.draft).toEqual(original.draft); expect(s.attempts).toEqual(original.attempts);
  await expect(service.selectPractice(other, s.id, { ...base(s), direction: "harder", practiceId: null, draftRevision: null, proposal })).rejects.toMatchObject({ code: "not_found" });
});

it("reserves future division tasks without revealing them and still permits adapting the current exercise", async () => {
  let s = await practice();
  const select = (candidate: unknown) => service.selectPractice(user, s.id, { ...base(s), direction: "adapt", practiceId: s.practice?.id ?? null, draftRevision: s.practice?.draft.revision ?? null, proposal: candidate });
  const future = [{ numerator: 3, denominator: 5 }, { numerator: 1, denominator: 10 }];
  for (const candidate of [
    { ...proposal, factors: future },
    { ...proposal, factors: [{ numerator: 6, denominator: 10 }, { numerator: 1, denominator: 10 }] },
    { ...proposal, factors: future, wholeLabel: "丝带", measurementUnit: "米", partLabels: ["丝带总长", "每段长度"] },
  ]) {
    const error = await select(candidate).then(() => null, e => e);
    expect(error).toMatchObject({ code: "invalid_practice_proposal", issues: [{ path: "proposal.factors", code: "reserved_lesson_example" }] });
    const visible = JSON.stringify(error.issues); expect(visible).not.toMatch(/3\/5|1\/10|丝带|迁移|transfer|6段|6瓶/);
    expect(await service.get(user, s.id)).toEqual(s);
  }
  // Same current math can deliberately receive a more supportive presentation.
  const current = { ...proposal, factors: [{ numerator: 2, denominator: 3 }, { numerator: 1, denominator: 6 }], support: "guided" };
  s = (await select(current)).session; expect(s.practice?.task).toMatchObject({ presentation: { mode: "guided" }, factors: current.factors });
  const preserved = s;
  await expect(select({ ...proposal, factors: future })).rejects.toMatchObject({ issues: [{ code: "reserved_lesson_example" }] });
  expect(await service.get(user, s.id)).toEqual(preserved); // rolled-back close event retains active practice
  s = (await service.selectPractice(user, s.id, { ...base(s), direction: "original", practiceId: s.practice!.id, draftRevision: s.practice!.draft.revision })).session;
  s = await submit(s, { kind: "area_fraction", figureId: "A", numerator: "4", denominator: "1" }); s = await act(s, "next");
  expect(s.currentStep?.name).toBe("transfer");
  s = (await select({ ...proposal, factors: future, support: "guided" })).session;
  expect(s.practice?.task.factors).toMatchObject(future); // once current, it may be scaffolded
});
