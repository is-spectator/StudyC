import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import { reviewedPractice, gradePractice } from "../src/market-courses/practice.js";
import { createApp } from "../src/api/app.js";
const source = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" };
type View = Awaited<ReturnType<ReviewedMarketClassroomService["get"]>>;
let db: Db, service: ReviewedMarketClassroomService, user: string, other: string;
beforeAll(async () => { db = await openTestDb(); service = new ReviewedMarketClassroomService(db); }, 30000);
beforeEach(async () => { const rows = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id"); user = rows[0]!.id; other = rows[1]!.id; });
afterAll(async () => { await db.close(); });
const begin = async () => (await service.start(user, { clientRequestId: randomUUID(), source })).session;
const base = (s: View) => ({ clientRequestId: randomUUID(), expectedVersion: s.version, stepId: String(s.currentStep?.id ?? "fraction-garden:report") });
const act = async (s: View, action: string, extra: Record<string, unknown> = {}) => (await service.act(user, s.id, { ...base(s), action, ...extra })).session;
const pbase = (s: View) => ({ practiceId: s.practice!.id, draftRevision: s.practice!.draft.revision });
const selectInput = (s: View, direction = "harder") => ({ ...base(s), direction, practiceId: s.practice?.id ?? null, draftRevision: s.practice?.draft.revision ?? null });
const select = async (s: View, direction = "harder") => (await service.selectPractice(user, s.id, selectInput(s, direction))).session;
const nested = { kind: "nested_fraction", referenceId: "tomato", operation: "multiply", numerator: "1", denominator: "4" };
const original = { kind: "area_fraction", figureId: "A", numerator: "2", denominator: "6" };
async function practice() {
  let s = await act(await begin(), "next");
  const answer = { kind: "reference_choice", choiceId: "base" };
  s = await act(s, "save_draft", { draftRevision: 0, answer });
  s = await act(s, "submit", { draftRevision: 1, answer, adultHelp: "none" });
  s = await act(s, "next"); return act(s, "next");
}
const pSave = (s: View, answer: unknown = nested) => act(s, "practice_save_draft", { ...pbase(s), answer });
const pSubmit = (s: View, answer: unknown = nested, adultHelp = "none") => act(s, "practice_submit", { ...pbase(s), answer, adultHelp });

it("reviews two- and three-level tasks separately, grades reference and relation as well as equivalent fractions", () => {
  const easy = reviewedPractice("easier"), hard = reviewedPractice("harder");
  expect(easy.task.factors).toHaveLength(2); expect(hard.task.factors).toHaveLength(3);
  expect(hard.task.diagram.layers.map(l => l.cells.length)).toEqual([18, 12]);
  expect(hard.task.diagram.layers.some(l => l.id === "harvest")).toBe(false);
  expect(gradePractice(hard, { ...nested, numerator: "3", denominator: "12" } as any)?.status).toBe("correct");
  expect(gradePractice(hard, { ...nested, referenceId: "whole" } as any)).toMatchObject({ status: "incorrect", checks: { reference: "incorrect", value: "correct" } });
  expect(gradePractice(hard, { ...nested, operation: "add" } as any)?.status).toBe("incorrect");
  expect(gradePractice(hard, { ...nested, denominator: "0" } as any)).toBeNull();
  expect(gradePractice(easy, { ...nested, referenceId: "vegetable" } as any)?.status).toBe("correct");
});

it("freezes a real reviewed variant and preserves the original draft/attempts on switch and return", async () => {
  let s = await practice();
  s = await act(s, "save_draft", { draftRevision: 0, answer: original });
  s = await act(s, "submit", { draftRevision: 1, answer: original, adultHelp: "none" });
  const saved = s;
  s = await select(s); expect(s.practice?.task.factors).toHaveLength(3);
  expect(s.draft).toEqual(saved.draft); expect(s.attempts).toEqual(saved.attempts);
  expect(JSON.stringify(s.practice)).not.toContain("expectedReference"); expect(JSON.stringify(s.practice)).not.toContain("hints");
  s = await pSave(s); s = await pSubmit(s);
  expect(s.practice!.attempts[0]).toMatchObject({ first: true, helpLevel: "I", grade: { status: "correct" } });
  expect(await new ReviewedMarketClassroomService(db).get(user, s.id)).toEqual(s);
  s = await select(s, "original"); expect(s.practice).toBeNull();
  expect(s.draft).toEqual(saved.draft); expect(s.attempts).toEqual(saved.attempts); expect(s.progress).toEqual(saved.progress);
  const rows = await db.query("SELECT * FROM study_classroom_attempts WHERE session_id=$1", [s.id]); expect(rows).toHaveLength(2);
  const events = await db.query("SELECT * FROM study_classroom_events WHERE session_id=$1 AND kind='practice_submitted'", [s.id]); expect(events).toHaveLength(1);
});

it("does not recreate a same-level challenge, replays requests, and rejects stale versions or scope", async () => {
  let s = await practice(); const input = selectInput(s);
  const first = await service.selectPractice(user, s.id, input); s = await pSave(first.session);
  const replay = await service.selectPractice(user, s.id, input); expect(replay.replayed).toBe(true); expect(replay.session).toEqual(s);
  expect(replay.receipt).toEqual(first.receipt);
  const same = await service.selectPractice(user, s.id, selectInput(s));
  expect(same).toMatchObject({ changed: false, reason: "已是这节样课现有最高挑战级别。" }); expect(same.session).toEqual(s);
  await expect(service.selectPractice(user, s.id, { ...input, direction: "easier" })).rejects.toMatchObject({ code: "idempotency_conflict" });
  await expect(service.selectPractice(user, s.id, { ...selectInput(s, "easier"), expectedVersion: s.version - 1 })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.selectPractice(user, s.id, { ...selectInput(s), practiceId: randomUUID() })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.selectPractice(other, s.id, selectInput(s))).rejects.toMatchObject({ code: "not_found" });
});

it("keeps invalid and immediate drafts, requires save before submit, and retains first errors after correction", async () => {
  let s = await select(await practice()); const answer = { ...nested, numerator: "", denominator: "0" };
  s = await pSave(s, answer); expect(s.practice!.draft.answer).toEqual(answer);
  await expect(pSubmit(s, answer)).rejects.toMatchObject({ code: "invalid_input" });
  const wrong = { ...nested, numerator: "1", denominator: "2" };
  await expect(pSubmit(s, wrong)).rejects.toMatchObject({ code: "version_conflict" });
  s = await pSave(s, wrong); s = await pSubmit(s, wrong); const first = s.practice!.attempts[0];
  expect(first?.grade.status).toBe("incorrect");
  const request = { ...base(s), ...pbase(s), action: "practice_save_draft", answer: nested };
  const saved = await service.act(user, s.id, request); s = saved.session;
  expect((await service.act(user, s.id, request)).receipt).toEqual(saved.receipt);
  s = await pSubmit(s); expect(s.practice!.attempts[0]).toEqual(first);
  expect(s.practice!.attempts[1]).toMatchObject({ first: false, helpLevel: "unknown", grade: { status: "correct" } });
  expect(s.attempts).toHaveLength(0); expect(s.draft.answer).toBeNull();
});

it("scopes model E exposure/context/ACK to the actual practice and never changes original evidence", async () => {
  let s = await practice(); s = await act(s, "save_draft", { draftRevision: 0, answer: original });
  s = await select(s); s = await pSave(s);
  const context = await service.getAiContext(user, s.id);
  expect(context).toMatchObject({ practiceId: s.practice!.id, step: { task: { kind: "nested_fraction" } }, currentDraft: { answer: nested } });
  expect(JSON.stringify(context)).not.toContain('"area_fraction"'); expect(context.currentAnswers).toEqual([]);
  const input = { ...base(s), practiceId: s.practice!.id, turnId: randomUUID(), text: "先找出最后一个分数对应的范围。" };
  await expect(service.issueExternalExplanation(user, s.id, { ...input, practiceId: undefined })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.issueExternalExplanation(user, s.id, { ...input, practiceId: randomUUID() })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.issueExternalExplanation(other, s.id, input)).rejects.toMatchObject({ code: "not_found" });
  await expect(service.issueExternalExplanation(user, s.id, { ...input, expectedVersion: s.version - 1 })).rejects.toMatchObject({ code: "version_conflict" });
  const issued = await service.issueExternalExplanation(user, s.id, input); s = issued.session;
  expect(s.deliveries).toEqual([]); expect(s.practice!.deliveries[0]).toMatchObject({ source: "model", level: "E", status: "issued" });
  expect((await service.issueExternalExplanation(user, s.id, input)).receipt).toEqual(issued.receipt);
  await expect(service.getAiContext(user, s.id)).rejects.toMatchObject({ code: "job_conflict" });
  await expect(pSubmit(s)).rejects.toMatchObject({ code: "job_conflict" });
  const delivery = s.practice!.deliveries[0]!;
  await expect(act(s, "ack_help", { deliveryId: delivery.id })).rejects.toMatchObject({ code: "job_conflict" });
  const ack = { ...base(s), ...pbase(s), action: "practice_ack_help", deliveryId: delivery.id };
  s = (await service.act(user, s.id, ack)).session;
  expect((await service.act(user, s.id, ack)).session).toEqual(s);
  await expect(service.issueExternalExplanation(user, s.id, { ...input, ...base(s) })).rejects.toMatchObject({ code: "idempotency_conflict" });
  expect((await service.getAiContext(user, s.id)).deliveredHelp[0]?.level).toBe("E");
  s = await pSubmit(s); expect(s.practice!.attempts[0]?.helpLevel).toBe("E");
  s = await select(s, "original"); s = await act(s, "submit", { draftRevision: 1, answer: original, adultHelp: "none" });
  expect(s.attempts[0]?.helpLevel).toBe("I"); expect(s.deliveries).toEqual([]);
});

it("rejects delayed writes and model exposure from a closed practice even with a fresh parent version", async () => {
  let s = await select(await practice()); const oldId = s.practice!.id;
  s = await pSave(s); const oldRevision = s.practice!.draft.revision;
  s = await select(s, "easier");
  const wrongScope = { practiceId: oldId, draftRevision: oldRevision };
  for (const [action, extra] of [["practice_save_draft", { answer: nested }], ["practice_submit", { answer: nested }], ["practice_request_help", {}], ["practice_ack_help", { deliveryId: randomUUID() }]] as const)
    await expect(act(s, action, { ...wrongScope, ...extra })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.issueExternalExplanation(user, s.id, { ...base(s), practiceId: oldId, turnId: randomUUID(), text: "旧题解释不能归入新题。" })).rejects.toMatchObject({ code: "version_conflict" });
  const before = s;
  await expect(service.act(other, s.id, { ...base(s), ...pbase(s), action: "practice_save_draft", answer: null })).rejects.toMatchObject({ code: "not_found" });
  expect(await service.get(user, s.id)).toEqual(before);
});

it("pauses/resumes the independent draft, blocks original advancement, and closes it explicitly on finish", async () => {
  let s = await select(await practice(), "easier"); s = await pSave(s, { ...nested, referenceId: "vegetable" });
  const savedPractice = s.practice;
  for (const action of ["next", "submit", "save_draft", "request_help"]) {
    const extra = action === "submit" ? { answer: original, draftRevision: 0 } : action === "save_draft" ? { answer: null, draftRevision: 0 } : {};
    await expect(act(s, action, extra)).rejects.toMatchObject({ code: "job_conflict" });
  }
  s = await act(s, "pause"); expect(s.practice!.capabilities.canSaveDraft).toBe(false);
  expect(s.practice!.draft).toEqual(savedPractice!.draft); await expect(pSave(s)).rejects.toMatchObject({ code: "job_conflict" });
  s = await act(s, "resume"); expect(s.practice).toEqual(savedPractice);
  s = await act(s, "finish"); expect(s.status).toBe("completed"); expect(s.practice).toBeNull();
  await expect(service.selectPractice(user, s.id, selectInput(s))).rejects.toMatchObject({ code: "job_conflict" });
  const events = await db.query<{ data: any }>("SELECT data FROM study_classroom_events WHERE session_id=$1 AND kind='practice_closed'", [s.id]);
  expect(events[0]?.data).toMatchObject({ practiceId: savedPractice!.id, reason: "finished" });
});

it("keeps reviewed hint ordinals local and conservatively remembers prior exposure to the same variant", async () => {
  let s = await select(await practice());
  s = await act(s, "practice_request_help", pbase(s));
  expect(s.practice!.deliveries[0]).toMatchObject({ ordinal: 1, source: "reviewed_course", level: "P" });
  s = await act(s, "practice_ack_help", { ...pbase(s), deliveryId: s.practice!.deliveries[0]!.id });
  const old = s.practice!.id;
  s = await select(s, "easier"); expect(s.practice!.draft.revision).toBe(0); expect(s.practice!.deliveries).toEqual([]);
  s = await select(s, "harder"); expect(s.practice!.id).not.toBe(old);
  s = await pSave(s); s = await pSubmit(s); expect(s.practice!.attempts[0]?.helpLevel).toBe("P");
});

it("rejects unauthenticated, CSRF, foreign-owner, invented-task and unavailable-step selection at the HTTP boundary", async () => {
  const s = await practice(), csrf = "a".repeat(43);
  const app = createApp(db, { releaseId: "practice-test", rateLimitSecret: new TextEncoder().encode("practice-test-rate-limit-synthetic000000"),
    sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
  const path = `/v1/study/classroom-sessions/${s.id}/native-practice`;
  const req = (body: unknown, owner = user, token = csrf) => app.request(path, { method: "POST", headers: { cookie: "__Host-planplan-session=" + owner,
    origin: "https://study.clyna.ai", "X-PlanPlan-Expected-User": owner, "X-CSRF-Token": token, "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await app.request(path, { method: "POST" })).status).toBe(401);
  expect((await req(selectInput(s), user, "wrong")).status).toBe(403);
  expect((await req(selectInput(s), other)).status).toBe(404);
  expect((await req({ ...selectInput(s), task: { correctAnswer: "1/4" } })).status).toBe(400);
  const result = await req(selectInput(s)); expect(result.status).toBe(200); expect((await result.json()).session.practice.task.kind).toBe("nested_fraction");
  const finished = await act((await service.get(user, s.id)), "finish");
  const opening = await begin(); await expect(service.selectPractice(user, opening.id, selectInput(opening))).rejects.toMatchObject({ code: "job_conflict" });
  expect(finished.status).toBe("completed");
});
