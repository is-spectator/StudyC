import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { GenerationStore } from "../src/generation/store.js";
import { DEFAULT_GENERATION_POLICY, type ClaimedGeneration } from "../src/generation/types.js";
import { ReviewedMarketClassroomService, type ReviewedClassroomView, type ReviewedClassroomResult } from "../src/services/reviewed-market-classrooms.js";
import { ClassroomAiService } from "../src/services/classroom-ai.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { createApp } from "../src/api/app.js";
const source = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1, contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" };
let db: Db, lessons: ReviewedMarketClassroomService, store: GenerationStore, ai: ClassroomAiService<ReviewedClassroomResult>, user: string, other: string, s: ReviewedClassroomView;
beforeAll(async () => { db = await openTestDb(); }, 30000);
afterAll(async () => db.close());
beforeEach(async () => {
  const rows = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id"); user = rows[0]!.id; other = rows[1]!.id;
  lessons = new ReviewedMarketClassroomService(db);
  store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, { provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "synthetic/reviewed-classroom", outputMode: "strict", maxOutputTokens: 1000, timeoutMs: 2000, providerOnly: [] });
  ai = new ClassroomAiService(db, store, lessons);
  await new LearnerService(db).edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, ageMonths: 132, parentDescription: "PRIVATE_PARENT_TEXT", nickname: "PRIVATE_NAME" } });
  s = (await lessons.start(user, { clientRequestId: randomUUID(), source })).session;
});
async function act(action: string, extra: object = {}) { s = (await lessons.act(user, s.id, { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action, ...extra })).session; }
const question = () => ({ clientRequestId: randomUUID(), expectedVersion: s.version, stepId: String(s.currentStep!.id), text: "我应该先看哪一部分？" });
async function settle(claim?: ClaimedGeneration) {
  const c = claim ?? (await store.claim())!; expect(c).not.toBeNull(); const source = c.snapshot.sources[0]!, quote = source.body.slice(0, 20);
  await store.settle(c, { status: "succeeded", errorCode: null, usage: { state: "reported", inputTokens: 10, outputTokens: 12, totalTokens: 22, costCredits: "0.0001", providerRequestId: "synthetic" }, result: { schemaVersion: 1, answer: "先读一读题目，说说这一次是在哪个范围里再平均分。", insufficientEvidence: false, citations: [{ sourceId: source.sourceId, materialId: source.materialId, version: source.version, quote, start: 0, end: quote.length, page: null }] } });
}
async function submit(answer: object) { await act("save_draft", { draftRevision: s.draft.revision, answer }); await act("submit", { draftRevision: s.draft.revision, answer, adultHelp: "none" }); }
describe("MKT-003 reviewed classroom AI", () => {
  it("freezes only the current question, first error, correction and unsubmitted draft", async () => {
    await act("next"); await submit({ kind: "reference_choice", choiceId: "whole" }); await submit({ kind: "reference_choice", choiceId: "base" });
    await act("save_draft", { draftRevision: s.draft.revision, answer: { kind: "reference_choice", choiceId: "outside" } });
    const context = await lessons.getAiContext(user, s.id);
    expect(context.currentDraft).toMatchObject({ status: "unsubmitted_not_evidence", answer: { choiceId: "outside" } });
    expect(context.currentAnswers.map(a => [a.first, a.answer, a.grade.status])).toEqual([[true, { kind: "reference_choice", choiceId: "whole" }, "incorrect"], [false, { kind: "reference_choice", choiceId: "base" }, "correct"]]);
    const input = question(), replies = await Promise.all([ai.create(user, s.id, input), ai.create(user, s.id, input)]);
    expect(replies[0]!.turn.id).toBe(replies[1]!.turn.id);
    const [row] = await db.query<{ source_body: string }>("SELECT source_body FROM study_classroom_ai_turns WHERE user_id=$1", [user]);
    for (const hidden of ["PRIVATE_PARENT_TEXT", "PRIVATE_NAME", '"transfer"', '"practice"', '"targets"', '"hints"', "advancePolicy", "releaseId"]) expect(row!.source_body).not.toContain(hidden);
    expect(row!.source_body).toContain("unsubmitted_not_evidence");
    expect(await db.query("SELECT id FROM study_generation_jobs WHERE user_id=$1", [user])).toHaveLength(1); await settle();
  });
  it("delivers one AI explanation atomically, preserving draft and exposing E only after ACK", async () => {
    await act("next"); await act("save_draft", { draftRevision: s.draft.revision, answer: { kind: "reference_choice", choiceId: "base" } });
    const { turn } = await ai.create(user, s.id, question()); await settle();
    expect(JSON.stringify(await ai.get(user, s.id, turn.id))).not.toContain("先读一读");
    const results = await Promise.all([ai.apply(user, s.id, turn.id), ai.apply(user, s.id, turn.id)]);
    expect(results.filter(r => !r.replayed)).toHaveLength(1); s = results[0]!.session;
    expect(s.deliveries[0]).toMatchObject({ source: "model", level: "E", ordinal: null, status: "issued" });
    expect(s.draft.answer).toEqual({ kind: "reference_choice", choiceId: "base" });
    await expect(lessons.getAiContext(user, s.id)).rejects.toMatchObject({ code: "job_conflict" });
    await expect(lessons.act(user, s.id, { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action: "submit", draftRevision: s.draft.revision, answer: s.draft.answer, adultHelp: "none" })).rejects.toMatchObject({ code: "job_conflict" });
    await act("ack_help", { deliveryId: s.deliveries[0]!.id }); await act("submit", { draftRevision: s.draft.revision, answer: s.draft.answer, adultHelp: "none" });
    expect(s.attempts[0]!.helpLevel).toBe("E");
    await act("request_help"); expect(s.deliveries.at(-1)).toMatchObject({ source: "reviewed_course", ordinal: 1 });
    const replay = await ai.apply(user, s.id, turn.id); expect(replay.receipt).toEqual(results[0]!.receipt); expect(replay.session.version).toBe(s.version);
  });
  it("does not retroactively turn an independent submission into an assisted attempt", async () => {
    await act("next"); await submit({ kind: "reference_choice", choiceId: "base" });
    expect((await lessons.getAiContext(user, s.id)).currentDraft.status).toBe("matches_submitted_answer");
    const { turn } = await ai.create(user, s.id, question()); await settle(); s = (await ai.apply(user, s.id, turn.id)).session;
    await act("ack_help", { deliveryId: s.deliveries[0]!.id }); expect(s.attempts[0]!.helpLevel).toBe("I");
    await act("next"); expect(s.adaptation.reason).toBe("diagnostic_assisted");
  });
  it("allows non-task AI acknowledgement without inventing a mathematical attempt", async () => {
    const { turn } = await ai.create(user, s.id, question()); await settle(); s = (await ai.apply(user, s.id, turn.id)).session;
    await act("ack_help", { deliveryId: s.deliveries[0]!.id }); expect(s.attempts).toEqual([]); expect(s.capabilities.canNext).toBe(true);
  });
  it("discards a running result after a draft change and preserves actual usage", async () => {
    await act("next"); const { turn } = await ai.create(user, s.id, question()), claim = (await store.claim())!;
    await act("save_draft", { draftRevision: s.draft.revision, answer: { kind: "reference_choice", choiceId: "outside" } }); await settle(claim);
    await expect(ai.apply(user, s.id, turn.id)).rejects.toMatchObject({ code: "version_conflict" });
    expect((await ai.get(user, s.id, turn.id)).turn.disposition).toBe("discarded"); expect((await lessons.get(user, s.id)).deliveries).toEqual([]); expect((await store.usage(user)).reportedTokens).toBe(22);
  });
  it("keeps all three reviewed hints independent of AI explanations", async () => {
    await act("next");
    for (let i = 1; i <= 3; i++) {
      const { turn } = await ai.create(user, s.id, question()); await settle(); s = (await ai.apply(user, s.id, turn.id)).session;
      await act("ack_help", { deliveryId: s.deliveries.find(d => d.status === "issued")!.id });
      await act("request_help"); const hint = s.deliveries.find(d => d.status === "issued")!; expect(hint.ordinal).toBe(i); await act("ack_help", { deliveryId: hint.id });
    }
    expect(s.capabilities.canRequestHelp).toBe(false); expect(s.deliveries).toHaveLength(6);
  });
  it("rolls back delivery and receipt when AI disposition persistence fails", async () => {
    const { turn } = await ai.create(user, s.id, question()); await settle();
    await db.exec("CREATE FUNCTION reviewed_fail_apply() RETURNS trigger AS $$BEGIN IF NEW.disposition='applied' THEN RAISE EXCEPTION 'synthetic fail'; END IF; RETURN NEW; END;$$ LANGUAGE plpgsql; CREATE TRIGGER reviewed_fail BEFORE UPDATE ON study_classroom_ai_turns FOR EACH ROW EXECUTE FUNCTION reviewed_fail_apply();");
    try { await expect(ai.apply(user, s.id, turn.id)).rejects.toThrow(/synthetic fail/); expect((await lessons.get(user, s.id)).version).toBe(s.version); expect((await lessons.get(user, s.id)).deliveries).toEqual([]); }
    finally { await db.exec("DROP TRIGGER reviewed_fail ON study_classroom_ai_turns; DROP FUNCTION reviewed_fail_apply();"); }
    expect((await ai.apply(user, s.id, turn.id)).replayed).toBe(false);
  });
  it("dispatches HTTP by owned stored runtime and retains CSRF and private result boundaries", async () => {
    const csrf = "a".repeat(43), app = createApp(db, { releaseId: "reviewed-ai-test", generationStore: store, rateLimitSecret: new TextEncoder().encode("reviewed-ai-rate-limit-synthetic00000"), sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
    const root = `/v1/study/classroom-sessions/${s.id}/ai-turns`;
    const req = (path: string, method = "GET", body?: unknown, who = user, token = csrf) => app.request(path, { method, headers: { cookie: "__Host-planplan-session=" + who, origin: "https://study.clyna.ai", "X-PlanPlan-Expected-User": who, "X-CSRF-Token": token, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect((await req(root)).status).toBe(200); expect((await req(root, "GET", undefined, other)).status).toBe(404);
    expect((await req(root, "POST", question(), user, "wrong")).status).toBe(403);
    const response = await req(root, "POST", question()); expect(response.status).toBe(202); const { turn } = await response.json(); await settle();
    expect((await req(root + `/${turn.id}/apply`, "POST", {}, other)).status).toBe(404);
    const result = await (await req(root + `/${turn.id}/apply`, "POST", {})).json(); expect(result.session.runtime).toBe("mkt-002.classroom.v1");
    expect(JSON.stringify(result)).not.toMatch(/jobId|source_body|PRIVATE_PARENT|context_snapshot/);
  });
});
