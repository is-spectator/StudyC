import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, type Db } from "../src/db/db.js";
import { migrate } from "../src/db/migrations.js";
import { openTestDb, sharedIdentity } from "./database.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import { CourseClassroomService } from "../src/services/course-classrooms.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { chooseInitialPath, chooseDiagnosticPath, REVIEWED_CLASSROOM_VERSION } from "../src/market-courses/session-contracts.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { createApp } from "../src/api/app.js";
import { KnowledgeStatusesService } from "../src/services/knowledge-statuses.js";
import { loadPinnedCoursePackage, packageContentHash } from "../src/market-courses/packages.js";
import * as catalogue from "../src/market-courses/catalogue.js";

const source = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" };
type View = Awaited<ReturnType<ReviewedMarketClassroomService["get"]>>;
let db: Db, service: ReviewedMarketClassroomService, user: string, other: string;
beforeAll(async () => { db = await openTestDb(); service = new ReviewedMarketClassroomService(db); }, 30000);
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "http://127.0.0.1:3312");
  const rows = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
  user = rows[0]!.id; other = rows[1]!.id;
});
afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await db.close(); });
const begin = async (owner = user) => (await service.start(owner, { clientRequestId: randomUUID(), source })).session;
const stepId = (s: View) => String(s.currentStep?.id ?? `${s.courseId}:report`);
const actionInput = (s: View, action: string, extra: Record<string, unknown> = {}) => ({ clientRequestId: randomUUID(), expectedVersion: s.version, stepId: stepId(s), action, ...extra });
const act = async (s: View, action: string, extra: Record<string, unknown> = {}, owner = user) => (await service.act(owner, s.id, actionInput(s, action, extra))).session;
async function submit(s: View, answer: Record<string, unknown>, adultHelp = "none") {
  s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer });
  return act(s, "submit", { draftRevision: s.draft.revision, answer, adultHelp });
}
const checkAnswer = { kind: "reference_choice", choiceId: "base" };
const practiceAnswer = { kind: "area_fraction", figureId: "A", numerator: "2", denominator: "6" };
async function practice() {
  let s = await act(await begin(), "next");
  s = await submit(s, checkAnswer); s = await act(s, "next"); return act(s, "next");
}

describe("MKT-002 reviewed classroom sessions", () => {
  it("binds the account's single learner and freezes card/release/evidence without exposing private context", async () => {
    const cards = new LearnerService(db);
    const card = await cards.edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, nickname: "测试孩子", ageMonths: 132,
      presentationPreference: "concise", parentDescription: "PRIVATE_FAMILY_DESCRIPTION" } });
    const s = await begin();
    expect(s).toMatchObject({ runtime: REVIEWED_CLASSROOM_VERSION, source, learnerId: card.id, learnerCardVersion: 1,
      adaptation: { reason: "unknown_diagnose_first" }, presentation: { density: "compact" } });
    const [stored] = await db.query<{ content_snapshot: any; content_sha256: string }>("SELECT content_snapshot,content_sha256 FROM study_classroom_sessions WHERE id=$1", [s.id]);
    expect(stored!.content_snapshot.learner.fields.nickname).toBe("测试孩子");
    expect(stored!.content_snapshot.relatedKnowledge).toEqual([
      { knowledgeId: "math-6a-u01-02", status: "unknown", assessmentAvailable: false }, { knowledgeId: "math-6a-u01-03", status: "unknown", assessmentAvailable: false },
    ]);
    expect(courseContentHash(stored!.content_snapshot)).toBe(stored!.content_sha256);
    await cards.edit(user, { expectedVersion: 1, fields: { ...card.fields, nickname: "修改后", presentationPreference: "example_first" } });
    expect(await new ReviewedMarketClassroomService(db).get(user, s.id)).toEqual(s);
    const serialized = JSON.stringify(s);
    for (const hidden of ["PRIVATE_FAMILY_DESCRIPTION", "parentDescription", "cardSha256", "standardVersions", "hints", "selectedCells", "wholePortion", "tasks", "sourceDigest"])
      expect(serialized).not.toContain(hidden);
    const identities = await db.query("SELECT * FROM study_learner_identities WHERE user_id=$1", [user]);
    expect(identities).toHaveLength(1);
    await expect(db.query("UPDATE study_classroom_sessions SET content_snapshot=$2 WHERE id=$1", [s.id, JSON.stringify({ changed: true })])).rejects.toThrow();
  });

  it("can begin before parent facts exist, without creating a second learner later", async () => {
    const s = await begin(); expect(s.learnerCardVersion).toBeNull();
    const card = await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    expect(card.id).toBe(s.learnerId);
    expect((await service.get(user, s.id)).learnerCardVersion).toBeNull();
  });

  it("coalesces repeated/concurrent apply requests; a replay is owner scoped and immutable", async () => {
    const input = { clientRequestId: randomUUID(), source };
    const first = await service.start(user, input);
    expect((await service.start(user, input)).receipt).toEqual(first.receipt);
    const starts = await Promise.all(Array.from({ length: 5 }, () => service.start(user, { clientRequestId: randomUUID(), source })));
    expect(new Set(starts.map(r => r.session.id))).toEqual(new Set([first.session.id]));
    const second = await service.start(other, input);
    expect(second.session.id).not.toBe(first.session.id); expect(second.session.learnerId).not.toBe(first.session.learnerId);
    await expect(service.start(user, { ...input, source: { ...source, version: 2 } })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(service.start(user, { clientRequestId: randomUUID(), source: { ...source, contentSha256: "f".repeat(64) } })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(service.get(other, first.session.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.operation(other, first.session.id, input.clientRequestId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("continues the frozen release even if the authoring catalogue becomes unavailable", async () => {
    let s = await begin(); s = await act(s, "pause");
    vi.spyOn(catalogue, "resolveReviewedMarketSource").mockRejectedValue(new Error("authoring server unavailable"));
    expect(await service.get(user, s.id)).toEqual(s);
    expect((await service.start(user, { clientRequestId: randomUUID(), source })).session).toEqual(s);
    const resumed = await act(s, "resume"); expect(resumed.status).toBe("active");
    vi.restoreAllMocks();
  });

  it("applying a newly published version continues an open old classroom, while a later new session pins the new version", async () => {
    const old = await begin(), folder = await mkdtemp(join(tmpdir(), "studyc-mkt002-release-"));
    try {
      await cp(fileURLToPath(new URL("../course-packages/fraction-garden/1", import.meta.url)), folder, { recursive: true });
      const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
      manifest.releaseId = "fraction-garden-v2"; manifest.version = 2;
      const nextSource = { ...source, releaseId: manifest.releaseId, version: 2, contentSha256: packageContentHash(manifest) };
      await writeFile(join(folder, "manifest.json"), JSON.stringify(manifest));
      // Test-only code-reviewed pin; it is not added to the production catalogue.
      const release = await loadPinnedCoursePackage(folder, { ...nextSource, kind: "reviewed_market_course", packageDirectory: "." });
      vi.spyOn(catalogue, "resolveReviewedMarketSource").mockResolvedValue(release);
      expect((await service.start(user, { clientRequestId: randomUUID(), source: nextSource })).session.source).toEqual(source);
      await act(old, "finish");
      const next = await service.start(user, { clientRequestId: randomUUID(), source: nextSource });
      expect(next.session.source).toEqual(nextSource); expect(next.session.id).not.toBe(old.id);
      expect((await service.get(user, old.id)).source).toEqual(source);
    } finally { vi.restoreAllMocks(); await rm(folder, { recursive: true, force: true }); }
  });

  it("an invalid/injected source or caller-supplied learner facts cannot create a classroom", async () => {
    for (const extra of [{ learnerId: randomUUID() }, { path: "standard" }, { knowledge: { mastered: true } }, { courseId: "other" }])
      await expect(service.start(user, { clientRequestId: randomUUID(), source, ...extra })).rejects.toThrow();
    await expect(service.start(user, { clientRequestId: randomUUID(), source: { ...source, version: 2 } })).rejects.toMatchObject({ code: "invalid_input" });
    expect((await service.list(user)).items).toEqual([]);
  });

  it("selects a reviewed supplement from a wrong diagnosis and preserves the first wrong answer", async () => {
    let s = await act(await begin(), "next");
    s = await submit(s, { ...checkAnswer, choiceId: "whole" });
    expect(s.attempts[0]).toMatchObject({ grade: { status: "incorrect" }, helpLevel: "I" });
    expect(s.capabilities.canNext).toBe(true);
    s = await act(s, "next");
    expect(s.adaptation).toMatchObject({ path: "supplement", reason: "diagnostic_incorrect", selectedAfterDiagnosis: true });
    expect(JSON.stringify(s.currentStep)).toContain("先圈出整块地");
    expect(await service.get(user, s.id)).toEqual(s);
    const rows = await db.query<{ response: unknown }>("SELECT response FROM study_classroom_attempts WHERE session_id=$1", [s.id]);
    expect(rows).toEqual([{ response: { ...checkAnswer, choiceId: "whole" } }]);
  });

  it("a correct independent diagnosis takes the standard path; unknown help is not claimed to be observed help", async () => {
    let s = await act(await begin(), "next"); s = await submit(s, checkAnswer); s = await act(s, "next");
    expect(s.adaptation.reason).toBe("diagnostic_independent_correct");
    expect(JSON.stringify(s.currentStep)).not.toContain("先圈出整块地");
    expect(chooseDiagnosticPath({ path: "standard", reason: "unknown_diagnose_first" }, [{ correct: true, helpLevel: "unknown" }], false))
      .toEqual({ path: "supplement", reason: "diagnostic_independence_unknown" });
  });

  it("preserves incomplete drafts across pause, service recreation and resume; stale versions cannot overwrite them", async () => {
    let s = await practice();
    const answer = { ...practiceAnswer, figureId: null, numerator: "", denominator: "0" };
    const before = s;
    s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer });
    expect(s.draft).toEqual({ revision: 1, answer });
    await expect(act(before, "save_draft", { draftRevision: 0, answer: practiceAnswer })).rejects.toMatchObject({ code: "version_conflict" });
    s = await act(s, "pause");
    expect(await new ReviewedMarketClassroomService(db).get(user, s.id)).toEqual(s);
    await expect(act(s, "submit", { draftRevision: 1, answer })).rejects.toMatchObject({ code: "job_conflict" });
    s = await act(s, "resume"); expect(s.draft.answer).toEqual(answer);
    await expect(act(s, "submit", { draftRevision: 1, answer })).rejects.toMatchObject({ code: "invalid_input" });
    expect((await service.get(user, s.id)).attempts).toHaveLength(0);
  });

  it("changes to a correct answer invalidate advancement, even if the child later restores the same text", async () => {
    let s = await practice(); s = await submit(s, practiceAnswer);
    expect(s.capabilities.canNext).toBe(true);
    const first = s.attempts[0];
    await expect(act(s, "submit", { draftRevision: s.draft.revision, answer: practiceAnswer, adultHelp: "none" })).rejects.toMatchObject({ code: "job_conflict" });
    s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer: { ...practiceAnswer, numerator: "0" } });
    expect(s.capabilities.canNext).toBe(false);
    await expect(act(s, "next")).rejects.toMatchObject({ code: "job_conflict" });
    s = await act(s, "save_draft", { draftRevision: s.draft.revision, answer: practiceAnswer });
    expect(s.capabilities.canNext).toBe(false);
    s = await act(s, "submit", { draftRevision: s.draft.revision, answer: practiceAnswer, adultHelp: "none" });
    expect(s.attempts).toHaveLength(2); expect(s.attempts[0]).toEqual(first);
    expect(s.attempts[1]!.helpLevel).toBe("unknown"); expect(s.capabilities.canNext).toBe(true);
  });

  it("a new save with the same final text invalidates a prior submission, but retrying that save does not", async () => {
    let s = await practice(); s = await submit(s, practiceAnswer);
    expect(s.capabilities.canNext).toBe(true);
    const input = actionInput(s, "save_draft", { draftRevision: s.draft.revision, answer: practiceAnswer }), revision = s.draft.revision;
    const first = await service.act(user, s.id, input); s = first.session;
    expect(s.draft.revision).toBe(revision + 1); expect(s.capabilities.canNext).toBe(false); expect(s.capabilities.canSubmit).toBe(true);
    const retry = await service.act(user, s.id, input); expect(retry.receipt).toEqual(first.receipt); expect(retry.session.draft.revision).toBe(s.draft.revision);
  });

  it("keeps issued help pending, advances three ordinals separately from strength, and freezes pre-submit exposure", async () => {
    let s = await practice(); s = await act(s, "save_draft", { draftRevision: 0, answer: practiceAnswer });
    for (let ordinal = 1; ordinal <= 3; ordinal++) {
      s = await act(s, "request_help");
      const d = s.deliveries.at(-1)!;
      expect(d).toMatchObject({ ordinal, level: "P", status: "issued" });
      expect(s.capabilities.canSubmit).toBe(false);
      await expect(act(s, "submit", { draftRevision: s.draft.revision, answer: practiceAnswer })).rejects.toMatchObject({ code: "job_conflict" });
      await expect(act(s, "request_help")).rejects.toMatchObject({ code: "job_conflict" });
      s = await act(s, "ack_help", { deliveryId: d.id });
      expect(s.draft.answer).toEqual(practiceAnswer);
    }
    expect(s.capabilities.canRequestHelp).toBe(false);
    s = await act(s, "submit", { draftRevision: s.draft.revision, answer: practiceAnswer, adultHelp: "none" });
    expect(s.attempts[0]).toMatchObject({ grade: { status: "correct" }, helpLevel: "P" });
    const [event] = await db.query<{ data: any }>("SELECT data FROM study_classroom_events WHERE session_id=$1 AND step_id=$2 AND kind='answer_submitted'", [s.id, stepId(s)]);
    expect(event!.data.helpSeenBeforeSubmit.map((d: any) => d.ordinal)).toEqual([1, 2, 3]);
  });

  it("help delivered after an answer does not rewrite that answer; foreign delivery acknowledgements are rejected", async () => {
    let s = await act(await begin(), "next"); s = await submit(s, checkAnswer);
    const first = s.attempts[0]; s = await act(s, "request_help");
    const delivery = s.deliveries[0]!;
    let b = await act(await begin(other), "next", {}, other);
    await expect(act(b, "ack_help", { deliveryId: delivery.id }, other)).rejects.toMatchObject({ code: "job_conflict" });
    s = await act(s, "ack_help", { deliveryId: delivery.id }); expect(s.attempts[0]).toEqual(first);
    s = await act(s, "next"); expect(s.adaptation.reason).toBe("diagnostic_assisted");
  });

  it("replays successful commands before CAS, but rejects changed bodies, wrong steps and competing writes", async () => {
    const s = await act(await begin(), "next"), input = actionInput(s, "save_draft", { draftRevision: 0, answer: checkAnswer });
    const saved = await service.act(user, s.id, input);
    expect(await service.act(user, s.id, input)).toMatchObject({ receipt: saved.receipt, replayed: true });
    expect((await service.operation(user, s.id, input.clientRequestId)).receipt).toEqual(saved.receipt);
    await expect(service.act(user, s.id, { ...input, answer: { ...checkAnswer, choiceId: "outside" } })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(service.act(user, s.id, { ...actionInput(saved.session, "next"), stepId: "fraction-garden:transfer" })).rejects.toMatchObject({ code: "version_conflict" });
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => act(saved.session, "pause")));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(3);
    const recovered = await service.operation(user, s.id, input.clientRequestId);
    expect(recovered.session.status).toBe("paused");
    expect(recovered.receipt.sessionVersion).toBeLessThan(recovered.session.version);
  });

  it("finishes early from paused or pending-help states without fabricating unseen tasks or attempts", async () => {
    let s = await act(await begin(), "next");
    s = await act(s, "save_draft", { draftRevision: 0, answer: { ...checkAnswer, choiceId: null } });
    s = await act(s, "request_help"); s = await act(s, "pause");
    const input = actionInput(s, "finish"), finished = await service.act(user, s.id, input);
    expect(finished.session).toMatchObject({ status: "completed", currentStep: null, progress: { attemptedTasks: 0, submissionCount: 0 } });
    expect((await service.act(user, s.id, input)).receipt).toEqual(finished.receipt);
    await expect(act(finished.session, "resume")).rejects.toThrow();
    const events = await db.query<{ step_id: string; kind: string }>("SELECT step_id,kind FROM study_classroom_events WHERE session_id=$1 AND kind='step_presented' ORDER BY sequence", [s.id]);
    expect(events.map(e => e.step_id)).toEqual(["fraction-garden:opening", "fraction-garden:check"]);
    expect(await db.query("SELECT id FROM study_classroom_attempts WHERE session_id=$1", [s.id])).toEqual([]);
    const [unfinished] = await db.query<{ data: any }>("SELECT data FROM study_classroom_events WHERE session_id=$1 AND kind='finished_by_child'", [s.id]);
    expect(unfinished!.data).toMatchObject({ assessed: false, draft: { answer: { ...checkAnswer, choiceId: null } } });
    expect(await db.query("SELECT * FROM study_curriculum_outbox WHERE session_id=$1", [s.id])).toEqual([]);
  });

  it("walks all six stages, preserves compound wrong answers, then records a new independent transfer", async () => {
    let s = await practice(); s = await submit(s, { ...practiceAnswer, figureId: "B" });
    expect(s.attempts[0]!.grade).toMatchObject({ status: "incorrect", checks: { representation: "incorrect", value: "correct" } });
    await expect(act(s, "next")).rejects.toMatchObject({ code: "job_conflict" });
    s = await submit(s, { ...practiceAnswer, numerator: "0", denominator: "5" });
    expect(s.attempts[1]!.answer).toMatchObject({ numerator: "0", denominator: "5" });
    s = await submit(s, { ...practiceAnswer, numerator: "1", denominator: "3" }); s = await act(s, "next");
    expect(s.currentStep!.name).toBe("transfer");
    expect(JSON.stringify(s.currentStep)).not.toContain("selectedCells");
    s = await submit(s, { kind: "formula_fraction", operation: "multiply", numerator: "6", denominator: "15" });
    expect(s.attempts[0]).toMatchObject({ grade: { status: "correct" }, helpLevel: "I" });
    s = await act(s, "next"); expect(s.currentStep!.name).toBe("report");
    s = await act(s, "next"); expect(s.status).toBe("completed");
    expect(s.progress).toMatchObject({ attemptedTasks: 3, submissionCount: 5 });
    expect(JSON.stringify(s)).not.toContain('"mastered"');
    const replay = await act(await begin(), "next");
    const repeated = await submit(replay, checkAnswer);
    expect(repeated.attempts[0]!.helpLevel).toBe("unknown");
    const knowledge = await new KnowledgeStatusesService(db).list(user);
    expect(knowledge.entries.every(e => e.status === "unknown")).toBe(true);
    expect(knowledge.entries.some(e => e.knowledgeId === "math-6a-u01-03")).toBe(false);
  });

  it("rolls back answer, version and events together if saving its receipt fails", async () => {
    let s = await act(await begin(), "next"); s = await act(s, "save_draft", { draftRevision: 0, answer: checkAnswer });
    const failing: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: async () => {},
      tx: (fn, key) => db.tx(q => fn({ exec: q.exec.bind(q), query: async <T>(sql: string, params?: unknown[]) => {
        if (sql.includes("INSERT INTO study_classroom_commands")) throw new Error("synthetic_receipt_failure");
        return q.query<T>(sql, params);
      } }), key) };
    await expect(new ReviewedMarketClassroomService(failing).act(user, s.id, actionInput(s, "submit", { draftRevision: s.draft.revision, answer: checkAnswer, adultHelp: "none" }))).rejects.toThrow("synthetic_receipt_failure");
    expect(await service.get(user, s.id)).toEqual(s);
    expect(await db.query("SELECT id FROM study_classroom_attempts WHERE session_id=$1", [s.id])).toHaveLength(0);
  });

  it("isolates new and old runtime lists and fails closed at unsupported old AI/act entry points", async () => {
    const s = await begin(), legacy = new CourseClassroomService(db);
    const old = await legacy.start(user, { clientRequestId: randomUUID(), courseId: "compose-five-v1" });
    expect((await legacy.list(user)).items.map(i => i.id)).toEqual([old.session.id]);
    expect((await service.list(user)).items.map(i => i.id)).toEqual([s.id]);
    await expect(legacy.getAiContext(user, s.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(legacy.act(user, s.id, actionInput(s, "next"))).rejects.toMatchObject({ code: "not_found" });
    await expect(service.get(user, old.session.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("authenticates and restores the reviewed runtime over the existing HTTP route", async () => {
    const csrf = "c".repeat(43), origin = "https://study.clyna.ai";
    const app = createApp(db, { releaseId: "mkt-002-test", rateLimitSecret: new TextEncoder().encode("mkt002-synthetic-rate-limit-secret-0000"),
      nativeHealthFetch: async () => Response.json({ success: true, status: "ok" }),
      sessionFetch: async (_input, init) => Response.json({ userId: new Headers(init?.headers).get("Cookie")!.split("=")[1], csrfToken: csrf }) });
    const req = (path: string, method = "GET", body?: unknown, owner = user, extra: Record<string, string> = {}) => app.request(path, { method,
      headers: { cookie: "__Host-planplan-session=" + owner, origin, "X-PlanPlan-Expected-User": owner, "X-CSRF-Token": csrf, "content-type": "application/json", ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const root = "/v1/study/classroom-sessions", input = { clientRequestId: randomUUID(), source };
    expect((await app.request(root)).status).toBe(401);
    expect((await req(root, "POST", input, user, { "X-CSRF-Token": "wrong" })).status).toBe(403);
    const response = await req(root, "POST", input); expect(response.status).toBe(201);
    const s = (await response.json()).session as View, path = `${root}/${s.id}`;
    expect((await req(path, "GET", undefined, other)).status).toBe(404);
    expect((await req(`${path}/actions`, "POST", actionInput(s, "next"), other)).status).toBe(404);
    expect((await req(path, "PATCH", {})).status).toBe(405);
    expect((await req(root + "?runtime=reviewed_market&runtime=reviewed_market")).status).toBe(400);
    expect((await req(root + "?runtime=reviewed_market&owner=other")).status).toBe(400);
    expect((await (await req(root)).json()).items).toEqual([]);
    expect((await (await req(root + "?runtime=reviewed_market")).json()).items[0].id).toBe(s.id);
    expect((await (await req(path)).json()).session).toEqual(s);
    const command = actionInput(s, "next");
    expect((await req(`${path}/actions`, "POST", command)).status).toBe(200);
    expect((await (await req(`${path}/actions/${command.clientRequestId}`)).json()).receipt.clientRequestId).toBe(command.clientRequestId);
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    expect((await req(path)).status).toBe(401);
  });

  it("restores an incomplete draft and pending hint after actually closing and reopening the database", async () => {
    const folder = await mkdtemp(join(tmpdir(), "studyc-mkt002-durable-")), url = `pglite://${join(folder, "db")}`;
    let disk: Db | undefined;
    try {
      disk = await openDb(url, { migrations: "none" }); await sharedIdentity(disk); await migrate(disk);
      const [identity] = await disk.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT) RETURNING id");
      const owner = identity!.id;
      let durable = new ReviewedMarketClassroomService(disk);
      let s = (await durable.start(owner, { clientRequestId: randomUUID(), source })).session;
      s = (await durable.act(owner, s.id, actionInput(s, "next"))).session;
      s = (await durable.act(owner, s.id, actionInput(s, "save_draft", { draftRevision: 0, answer: { ...checkAnswer, choiceId: null } }))).session;
      s = (await durable.act(owner, s.id, actionInput(s, "request_help"))).session;
      s = (await durable.act(owner, s.id, actionInput(s, "pause"))).session;
      await disk.close(); disk = undefined;
      disk = await openDb(url); durable = new ReviewedMarketClassroomService(disk);
      expect(await durable.get(owner, s.id)).toEqual(s);
      s = (await durable.act(owner, s.id, actionInput(s, "resume"))).session;
      expect(s.draft.answer).toEqual({ ...checkAnswer, choiceId: null });
      expect(s.capabilities.canSubmit).toBe(false);
      s = (await durable.act(owner, s.id, actionInput(s, "ack_help", { deliveryId: s.deliveries[0]!.id }))).session;
      expect(s.deliveries[0]!.status).toBe("acknowledged");
    } finally { await disk?.close(); await rm(folder, { recursive: true, force: true }); }
  }, 60000);
});

describe("reviewed path policy only uses supported evidence", () => {
  const known = (status: "unknown" | "needs_practice" | "mastered") => ({ knowledgeId: "math-6a-u01-02", status, assessmentAvailable: true });
  it("selects support for trusted needs-practice and standard for all-mastered evidence", () => {
    expect(chooseInitialPath([known("needs_practice")])).toEqual({ path: "supplement", reason: "knowledge_needs_practice" });
    expect(chooseInitialPath([known("mastered")])).toEqual({ path: "standard", reason: "knowledge_mastered" });
    expect(chooseInitialPath([known("mastered"), { ...known("unknown"), knowledgeId: "math-6a-u01-03" }]).reason).toBe("unknown_diagnose_first");
  });
  it("does not use unsupported states or discard a previously verified support requirement", () => {
    expect(chooseInitialPath([{ ...known("mastered"), assessmentAvailable: false }]).reason).toBe("unknown_diagnose_first");
    const initial = chooseInitialPath([known("needs_practice")]);
    expect(chooseDiagnosticPath(initial, [{ correct: true, helpLevel: "I" }], false)).toEqual(initial);
  });
});
