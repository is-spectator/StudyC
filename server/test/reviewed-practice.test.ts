import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import { reviewedPractice, gradePractice, compilePractice, practiceDefinitionSchema, practiceFingerprint, readPractice, PracticeProposalError, type PracticeProposal } from "../src/market-courses/practice.js";
import { createApp } from "../src/api/app.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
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
const hardProposal: PracticeProposal = { version: 1, wholeLabel: "整块地", partLabels: ["蔬菜地", "番茄地", "已收获番茄地"],
  factors: [{ numerator: 3, denominator: 4 }, { numerator: 2, denominator: 3 }, { numerator: 1, denominator: 2 }],
  focus: "reference", support: "standard", reason: "PRIVATE_DYNAMIC_REASON" };
const easyProposal: PracticeProposal = { ...hardProposal, partLabels: ["蔬菜地", "番茄地"], factors: [{ numerator: 1, denominator: 2 }, { numerator: 1, denominator: 2 }], support: "guided" };
const selectInput = (s: View, direction = "harder") => ({ ...base(s), direction, practiceId: s.practice?.id ?? null, draftRevision: s.practice?.draft.revision ?? null,
  ...(direction === "original" ? {} : { proposal: direction === "easier" ? easyProposal : hardProposal }) });
const select = async (s: View, direction = "harder") => (await service.selectPractice(user, s.id, selectInput(s, direction))).session;
const nested = { kind: "nested_fraction", referenceId: "tomato", operation: "multiply", numerator: "1", denominator: "4" } as const;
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

it("rejects unchanged challenge parameters instead of preset no-op, replays requests, and accepts another harder task", async () => {
  let s = await practice(); const input = selectInput(s);
  const first = await service.selectPractice(user, s.id, input); s = await pSave(first.session);
  const replay = await service.selectPractice(user, s.id, input); expect(replay.replayed).toBe(true); expect(replay.session).toEqual(s);
  expect(replay.receipt).toEqual(first.receipt);
  await expect(service.selectPractice(user, s.id, selectInput(s))).rejects.toMatchObject({ code: "invalid_practice_proposal", issues: [{ code: "difficulty_mismatch" }] });
  await expect(service.selectPractice(user, s.id, { ...input, direction: "easier" })).rejects.toMatchObject({ code: "idempotency_conflict" });
  await expect(service.selectPractice(user, s.id, { ...selectInput(s, "easier"), expectedVersion: s.version - 1 })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.selectPractice(user, s.id, { ...selectInput(s), practiceId: randomUUID() })).rejects.toMatchObject({ code: "version_conflict" });
  await expect(service.selectPractice(other, s.id, selectInput(s))).rejects.toMatchObject({ code: "not_found" });
  const harder = { ...hardProposal, factors: [{ numerator: 4, denominator: 5 }, { numerator: 3, denominator: 4 }, { numerator: 1, denominator: 2 }] };
  const changed = await service.selectPractice(user, s.id, { ...selectInput(s), proposal: harder });
  expect(changed.changed).toBe(true); expect(changed.session.practice!.id).not.toBe(s.practice!.id);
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

it("compiles all accepted two/three-layer combinations through denominator six with nested exact grids and no painted answer", () => {
  const fractions = Array.from({ length: 5 }, (_, i) => i + 2).flatMap(denominator => Array.from({ length: denominator - 1 }, (_, j) => ({ numerator: j + 1, denominator })));
  let accepted = 0;
  for (const a of fractions) for (const b of fractions) for (const tail of [null, ...fractions]) {
    const factors = tail ? [a, b, tail] : [a, b];
    let definition;
    try { definition = compilePractice({ ...hardProposal, partLabels: hardProposal.partLabels.slice(0, factors.length), factors }, "adapt"); }
    catch (error) { expect(error).toBeInstanceOf(PracticeProposalError); continue; }
    accepted++;
    const { diagram } = definition.task, total = diagram.rows * diagram.columns;
    expect(total).toBeLessThanOrEqual(96); expect(Math.max(diagram.rows, diagram.columns)).toBeLessThanOrEqual(12);
    expect(diagram.layers).toHaveLength(factors.length - 1);
    let numerator = 1, denominator = 1, prior = new Set(Array.from({ length: total }, (_, n) => n));
    for (let i = 0; i < factors.length; i++) {
      numerator *= factors[i]!.numerator; denominator *= factors[i]!.denominator;
      if (i < factors.length - 1) {
        const cells = diagram.layers[i]!.cells;
        expect(cells.length * denominator).toBe(total * numerator);
        expect(cells.every(cell => prior.has(cell))).toBe(true); expect(new Set(cells).size).toBe(cells.length);
        prior = new Set(cells);
      }
    }
    const answer = { ...nested, referenceId: factors.length === 3 ? "tomato" : "vegetable", numerator: String(numerator), denominator: String(denominator) } as const;
    expect(gradePractice(definition, answer)?.status).toBe("correct");
    expect(gradePractice(definition, { ...answer, referenceId: "whole" })?.checks.reference).toBe("incorrect");
  }
  expect(accepted).toBeGreaterThan(500);
});

it("rejects missing/unbounded/leaking proposals and returns structured HTTP corrections without a preset fallback", async () => {
  const s = await practice(), originalVersion = s.version;
  for (const proposal of [undefined, { ...hardProposal, answer: "1/4" }, { ...hardProposal, wholeLabel: "答案等于四分之一" },
    { ...hardProposal, wholeLabel: "<script>" }, { ...hardProposal, partLabels: ["一层"] },
    { ...hardProposal, factors: [{ numerator: 2, denominator: 2 }, { numerator: 1, denominator: 3 }, { numerator: 1, denominator: 2 }] },
    { ...hardProposal, factors: [{ numerator: 1, denominator: 12 }, { numerator: 1, denominator: 12 }, { numerator: 1, denominator: 12 }] }])
    await expect(service.selectPractice(user, s.id, { ...selectInput(s), proposal })).rejects.toMatchObject({ code: "invalid_practice_proposal" });
  expect((await service.get(user, s.id)).version).toBe(originalVersion);
  const csrf = "b".repeat(43), app = createApp(db, { releaseId: "dynamic-proposal", rateLimitSecret: new TextEncoder().encode("dynamic-proposal-synthetic-test000000"),
    sessionFetch: async () => Response.json({ userId: user, csrfToken: csrf }) });
  const req = (body: string) => app.request(`/v1/study/classroom-sessions/${s.id}/native-practice`, { method: "POST", headers: {
    cookie: "__Host-planplan-session=" + user, origin: "https://study.clyna.ai", "X-PlanPlan-Expected-User": user, "X-CSRF-Token": csrf, "content-type": "application/json" }, body });
  const invalid = await req(JSON.stringify({ ...selectInput(s), proposal: { ...hardProposal, factors: [] } }));
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: { code: "invalid_practice_proposal", issues: [{ path: "proposal.factors", code: "invalid_field" }] } });
  const valid = { ...selectInput(s), proposal: { ...hardProposal, wholeLabel: "故事书".repeat(5), partLabels: ["故事篇章".repeat(4), "阅读篇章".repeat(4), "复述篇章".repeat(4)], reason: "学习依据".repeat(60) } };
  const encoded = JSON.stringify(valid).replace(/[\u0080-\uffff]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
  expect(encoded.length).toBeGreaterThan(2048);
  expect((await req(encoded)).status).toBe(200);
});

it("allows adapt themes/support without laundering equivalent-fraction help or treating a request as mastery", async () => {
  let s = await select(await practice());
  s = await act(s, "practice_request_help", pbase(s));
  const theme = { ...hardProposal, wholeLabel: "全部贴纸", partLabels: ["动物贴纸", "猫咪贴纸", "已送出猫咪贴纸"], factors: [{ numerator: 6, denominator: 8 }, { numerator: 4, denominator: 6 }, { numerator: 2, denominator: 4 }] };
  await expect(service.selectPractice(user, s.id, { ...selectInput(s, "adapt"), proposal: theme })).rejects.toMatchObject({ code: "job_conflict" });
  s = await act(s, "practice_ack_help", { ...pbase(s), deliveryId: s.practice!.deliveries[0]!.id });
  const before = s;
  s = (await service.selectPractice(user, s.id, { ...selectInput(s, "adapt"), proposal: theme })).session;
  expect(s.practice!.source.version).toBe(2); expect(s.practice!.task.factors.map(f => f.denominator)).toEqual([4, 3, 2]);
  expect(s.practice!.task.prompt).toContain("猫咪贴纸"); expect(s.practice!.deliveries).toEqual([]);
  s = await pSave(s); s = await pSubmit(s); expect(s.practice!.attempts[0]?.helpLevel).toBe("P");
  expect(s.progress).toEqual(before.progress);
  await expect(service.selectPractice(user, s.id, { ...selectInput(s, "adapt"), proposal: { ...theme, reason: "新的理由不能伪装新题" } })).rejects.toMatchObject({ issues: [{ code: "duplicate_practice" }] });
  s = (await service.selectPractice(user, s.id, { ...selectInput(s, "easier"), proposal: { ...theme, support: "guided" } })).session;
  expect("presentation" in s.practice!.task && s.practice!.task.presentation.mode).toBe("guided");
  expect(practiceFingerprint(compilePractice(theme, "adapt"))).toBe(practiceFingerprint(reviewedPractice("harder")));
});

it("freezes selection evidence privately and retains first errors even when bounded recent history truncates", async () => {
  const cards = new LearnerService(db);
  await cards.edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, ageMonths: 120, language: "zh-CN", responseMode: "write", sessionMinutes: 15,
    readingSupport: "self_read", presentationPreference: "example_first", learningGoal: "理解分数之间的范围关系", parentDescription: "PRIVATE_FAMILY_NEVER_EXPORT" } });
  let s = await practice();
  for (let i = 0; i < 13; i++) {
    const answer = i === 0 ? { ...original, figureId: "C" } : original;
    s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer });
    s = await act(s, "submit", { draftRevision: s.draft.revision, answer, adultHelp: "none" });
  }
  const selectedAtVersion = s.version;
  s = await select(s);
  for (let i = 0; i < 8; i++) { const answer = i === 0 ? { ...nested, referenceId: "whole" } : nested; s = await pSave(s, answer); s = await pSubmit(s, answer); }
  const context = await service.getAiContext(user, s.id);
  expect(context.profile).toMatchObject({ cardVersion: 1, ageMonths: 120, responseMode: "write", sessionMinutes: 15, learningGoal: "理解分数之间的范围关系" });
  expect(context.knowledge.state).toBe("frozen_at_classroom_start");
  expect(context.learningHistory.originalFirstAttempts.find(a => a.stepId.endsWith(":practice"))?.grade.status).toBe("incorrect");
  expect(context.learningHistory.originalAttemptsTruncated).toBe(true);
  expect(context.learningHistory.recentPractices.at(-1)).toMatchObject({ attemptsTruncated: true, firstAttempt: { first: true, grade: { status: "incorrect" } } });
  expect(JSON.stringify(context)).not.toContain("PRIVATE_FAMILY_NEVER_EXPORT"); expect(JSON.stringify(context)).not.toContain("PRIVATE_DYNAMIC_REASON");
  const [event] = await db.query<{ data: any }>("SELECT data FROM study_classroom_events WHERE session_id=$1 AND kind='practice_selected'", [s.id]);
  expect(event!.data).toMatchObject({ selectedAtSessionVersion: selectedAtVersion, learnerCardVersion: 1, definition: { version: 2, proposal: { reason: "PRIVATE_DYNAMIC_REASON" } } });
  expect(event!.data.selectionContextSha256).toBe(courseContentHash(event!.data.selectionContext));
  expect(JSON.stringify(s.practice)).not.toContain("PRIVATE_DYNAMIC_REASON");
});

const originalMathProposal: PracticeProposal = { ...easyProposal, wholeLabel: "全部路程", partLabels: ["公路路程", "已行驶公路路程"],
  factors: [{ numerator: 4, denominator: 6 }, { numerator: 2, denominator: 4 }], support: "standard" };
const originalMathAnswer = { ...nested, referenceId: "vegetable", numerator: "1", denominator: "3" };
it("carries original-task model help into same-math adaptation without rewriting its earlier independent attempt", async () => {
  let s = await practice();
  s = await act(s, "save_draft", { draftRevision: 0, answer: original });
  s = await act(s, "submit", { draftRevision: 1, answer: original, adultHelp: "none" });
  const first = s.attempts[0]; expect(first?.helpLevel).toBe("I");
  s = (await service.issueExternalExplanation(user, s.id, { ...base(s), turnId: randomUUID(), text: "先找出两个分数各自的参照范围。" })).session;
  await expect(service.selectPractice(user, s.id, { ...selectInput(s, "adapt"), proposal: originalMathProposal })).rejects.toMatchObject({ code: "job_conflict" });
  s = await act(s, "ack_help", { deliveryId: s.deliveries[0]!.id });
  s = (await service.selectPractice(user, s.id, { ...selectInput(s, "adapt"), proposal: originalMathProposal })).session;
  s = await pSave(s, originalMathAnswer); s = await pSubmit(s, originalMathAnswer);
  expect(s.practice!.attempts[0]).toMatchObject({ grade: { status: "correct" }, helpLevel: "E" });
  expect(s.attempts[0]).toEqual(first);
});

it("carries same-math practice help back to a later original submission while preserving separate records", async () => {
  let s = await practice(); s = await act(s, "save_draft", { draftRevision: 0, answer: original });
  s = (await service.selectPractice(user, s.id, { ...selectInput(s, "adapt"), proposal: originalMathProposal })).session;
  s = (await service.issueExternalExplanation(user, s.id, { ...base(s), practiceId: s.practice!.id, turnId: randomUUID(), text: "先确定第二个分数参照的是哪一段路程。" })).session;
  s = await act(s, "practice_ack_help", { ...pbase(s), deliveryId: s.practice!.deliveries[0]!.id });
  s = await select(s, "original"); expect(s.attempts).toEqual([]); expect(s.deliveries).toEqual([]);
  s = await act(s, "submit", { draftRevision: 1, answer: original, adultHelp: "none" });
  expect(s.attempts[0]).toMatchObject({ grade: { status: "correct" }, helpLevel: "E" });
  expect(s.progress.submissionCount).toBe(2);
});

it("replays v1 snapshots and inherits historical practice help even without the new original-variation field", async () => {
  const legacy = reviewedPractice("easier"), oldPracticeId = randomUUID();
  expect(readPractice([{ step_id: "old:practice", kind: "practice_selected", created_at: new Date(), data: {
    practiceId: oldPracticeId, definition: legacy, contentSha256: courseContentHash(legacy), practiceFingerprint: practiceFingerprint(legacy) } }], "old:practice")?.definition.version).toBe(1);
  let s = await practice(); s = await act(s, "save_draft", { draftRevision: 0, answer: original });
  const definition = compilePractice(originalMathProposal, "adapt"), id = randomUUID(), deliveryId = randomUUID();
  const common = { practiceId: id, practiceFingerprint: practiceFingerprint(definition) };
  for (const [kind, data] of [
    ["practice_selected", { ...common, definition, contentSha256: courseContentHash(definition) }],
    ["practice_help_issued", { ...common, deliveryId, helpId: `model:${randomUUID()}`, level: "E", text: "旧记录中的同数学帮助。", ordinal: null, source: "model" }],
    ["practice_help_acknowledged", { ...common, deliveryId, level: "E", ordinal: null }],
  ] as const) await db.query(`INSERT INTO study_classroom_events(user_id,session_id,sequence,step_index,step_id,kind,data)
    VALUES($1,$2,(SELECT coalesce(max(sequence),0)+1 FROM study_classroom_events WHERE session_id=$2),$3,$4,$5,$6)`, [user, s.id, s.stepIndex, s.currentStep!.id, kind, JSON.stringify(data)]);
  s = await service.get(user, s.id); expect(s.practice!.deliveries[0]?.status).toBe("acknowledged");
  s = await select(s, "original"); s = await act(s, "submit", { draftRevision: 1, answer: original, adultHelp: "none" });
  expect(s.attempts[0]?.helpLevel).toBe("E");
});

it("rejects explicit area/count mismatch and incomplete action labels while allowing coherent car or garden subsets", () => {
  const bad = { ...hardProposal, wholeLabel: "停车场", partLabels: ["小汽车区", "红色小汽车", "已售出"] };
  try { compilePractice(bad, "adapt"); throw new Error("Expected proposal rejection"); }
  catch (error) {
    expect(error).toBeInstanceOf(PracticeProposalError);
    expect((error as PracticeProposalError).issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "proposal.partLabels.1", code: "measurement_mismatch" }),
      expect.objectContaining({ path: "proposal.partLabels.2", code: "incomplete_label" }),
    ]));
    expect((error as PracticeProposalError).issues.some(issue => issue.path === "proposal.partLabels.0")).toBe(false);
  }
  const cars = compilePractice({ ...hardProposal, wholeLabel: "全部玩具汽车", partLabels: ["红色玩具汽车", "电动红色玩具汽车", "已售红色电动汽车"] }, "adapt");
  expect(cars.task.prompt).toContain("已售红色电动汽车占电动红色玩具汽车");
  expect(cars.task.title).toBe("已售红色电动汽车占全部玩具汽车的几分之几？");
  expect(compilePractice({ ...hardProposal, wholeLabel: "整座庭园", partLabels: ["蔬菜地", "番茄地", "已收获番茄地"] }, "adapt").task.factors).toHaveLength(3);
  for (const action of ["已售出", "已采摘", "已收获", "已读", "已售出的部分"])
    expect(() => compilePractice({ ...hardProposal, partLabels: ["蔬菜地", "番茄地", action] }, "adapt")).toThrow(PracticeProposalError);
  // Previously saved v2 definitions remain readable; the new heuristic is generation-only.
  const historical = { ...cars, proposal: bad };
  expect(practiceDefinitionSchema.parse(historical).version).toBe(2);
});
