import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { CourseService } from "../src/services/courses.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { createStudySet } from "../src/services/study-data.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import { EMPTY_LESSON_DRAFT, type LessonDraft, type LessonSessionView } from "../src/teaching/lesson-session-contracts.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";
const csrf = "s".repeat(43), origin = "https://study.clyna.ai";
const answer = (fields: Partial<LessonDraft> = {}): LessonDraft => ({ ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", ...fields });

describe("real fixed-course lesson sessions and append-only learning records", () => {
  let db: Db, user: string, other: string, set: string, otherSet: string, courseId: string;
  let app: ReturnType<typeof createApp>, service: LessonSessionService;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "课堂" })).studySet.id;
    otherSet = (await createStudySet(db, other, { clientRequestId: randomUUID(), title: "他人课堂" })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    const courses = new CourseService(db);
    courseId = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course.id;
    await courses.confirm(user, set, courseId, { clientRequestId: randomUUID(), expectedVersion: 1 });
    service = new LessonSessionService(db);
    app = createApp(db, { releaseId: "lesson-test", rateLimitSecret: new TextEncoder().encode("lesson-synthetic-test-rate-limit-00000"), sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
  }, 30000);
  afterEach(async () => db.close());
  const path = (sid: string, inSet = set) => `/v1/study/sets/${inSet}/lesson-sessions/${sid}`;
  const startPath = (cid = courseId, inSet = set) => `/v1/study/sets/${inSet}/courses/${cid}/sessions`;
  const req = (url: string, method = "GET", body?: unknown, who = user, extra: Record<string, string> = {}) => app.request(url, { method, headers: { cookie: "__Host-planplan-session=" + who, origin, "X-PlanPlan-Expected-User": who, "X-CSRF-Token": csrf, "content-type": "application/json", ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const begin = async (): Promise<LessonSessionView> => {
    const response = await req(startPath(), "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1 });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(201);
    return body.session;
  };
  const act = async (s: LessonSessionView, action: string, fields: Record<string, unknown> = {}): Promise<LessonSessionView> => {
    const response = await req(path(s.id) + "/actions", "POST", { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action, ...fields });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.session;
  };
  const reach = async (target: string, s?: LessonSessionView) => {
    let current = s ?? await begin();
    while (current.currentStep!.id !== target) current = await act(current, "skip", { draft: null });
    return current;
  };
  const finish = async (s: LessonSessionView) => {
    while (s.status !== "completed") s = await act(s, "skip", { draft: null });
    return s;
  };

  it("starts through the actual nested course HTTP route, freezes snapshots and shows no pre-answer evaluation or future pack", async () => {
    const s = await begin();
    expect(s).toMatchObject({ status: "active", version: 1, courseId, courseVersion: 1, learnerCardVersion: 1, stepCount: 7, stepIndex: 0, currentStep: { id: "D01", responseKind: "enumeration" }, feedback: null, delivery: null, attempts: [] });
    expect(s.capabilities).toMatchObject({ canNext: false, canSubmit: true });
    const raw = JSON.stringify(s);
    expect(raw).not.toMatch(/"(?:pack_snapshot|content_snapshot|analysis|teacher|parentScript|hints|expected|totalCount)"/);
    expect(raw).not.toContain("G04-instruction");
    expect((await (await req(path(s.id))).json()).session).toEqual(s);
    const privateRows = await db.query("SELECT pack_snapshot,content_snapshot FROM study_lesson_sessions WHERE id=$1", [s.id]);
    expect(privateRows).toHaveLength(1);
    expect(await db.query("SELECT * FROM study_lesson_outbox")).toHaveLength(1);
  });
  it("reuses open and paused sessions across start requests while replaying keys safely", async () => {
    const key = randomUUID(), body = { clientRequestId: key, expectedCourseVersion: 1 };
    const pair = await Promise.all([req(startPath(), "POST", body), req(startPath(), "POST", body)]);
    expect(pair.map((r) => r.status).sort()).toEqual([200, 201]);
    let s = (await pair[0]!.json()).session;
    const repeated = await (await req(startPath(), "POST", { ...body, clientRequestId: randomUUID() })).json();
    expect(repeated.session.id).toBe(s.id);
    s = await act(s, "pause", { draft: answer({ text: "还想再看看" }) });
    const reopened = await (await req(startPath(), "POST", { ...body, clientRequestId: randomUUID() })).json();
    expect(reopened.session).toMatchObject({ id: s.id, status: "paused", draft: { text: "还想再看看" } });
    expect(await db.query("SELECT id FROM study_lesson_sessions")).toHaveLength(1);
    expect((await req(startPath(), "POST", { ...body, expectedCourseVersion: 2 })).status).toBe(409);
  });
  it("records a total-only response and a free explanation without inventing missing enumeration or understanding", async () => {
    let s = await begin();
    s = await act(s, "submit", { answer: answer({ total: 2 }) });
    expect(s.attempts[0]).toMatchObject({ first: true, helpSnapshot: { independence: "I" }, checks: { coverage: "unobserved", deduplication: "unobserved", groups: "unobserved", total: "incorrect" } });
    expect(JSON.stringify(s.feedback)).not.toMatch(/3条|"expected"|"missing"/);
    s = await act(s, "submit", { answer: answer({ text: "我还没有找到顺序" }) });
    expect(s.attempts[1]!.checks).toMatchObject({ coverage: "unobserved", total: "unobserved", explanation: "recorded" });
    expect(s.attempts[0]!.response.total).toBe(2);
    const record = (await (await req(path(s.id) + "/record")).json()).record;
    expect(record.attempts).toHaveLength(2);
    expect(JSON.stringify(record)).not.toMatch(/"(?:pack_snapshot|content_snapshot|analysis|expected|parentScript)"/);
  });
  it("preserves raw pair add/remove directions and first answers after a strategy-supported correction", async () => {
    let s = await begin();
    const original = answer({ pairs: [{ from: "A", to: "B" }, { from: "B", to: "A" }], pairEvents: [{ kind: "add", from: "A", to: "B" }, { kind: "add", from: "B", to: "A" }, { kind: "remove", from: "A", to: "B" }, { kind: "add", from: "A", to: "B" }], total: 2 });
    s = await act(s, "submit", { answer: original });
    expect(s.attempts[0]!.checks).toMatchObject({ coverage: "incomplete", deduplication: "repeated" });
    s = await act(s, "request_help");
    expect(s.delivery).toMatchObject({ level: "P", status: "issued" });
    s = await act(s, "ack_help", { deliveryId: s.delivery!.deliveryId });
    s = await act(s, "submit", { answer: answer({ pairs: enumerateSegments(s.currentStep!.graph!), total: 3 }) });
    expect(s.attempts[0]!.response).toEqual(original);
    expect(s.attempts[0]!.helpSnapshot.independence).toBe("I");
    expect(s.attempts[1]).toMatchObject({ first: false, helpSnapshot: { independence: "P" }, checks: { coverage: "complete", deduplication: "unique" } });
  });
  it("distinguishes adult read/faithful recording, mathematics help, answers and unknown help", async () => {
    let s = await begin();
    s = await act(s, "submit", { answer: answer({ total: 3, adultHelp: "access_only" }) });
    expect(s.attempts[0]!.helpSnapshot.independence).toBe("I");
    s = await act(s, "submit", { answer: answer({ total: 3, adultHelp: "math_hint" }) });
    expect(s.attempts[1]!.helpSnapshot.independence).toBe("P");
    s = await act(s, "submit", { answer: answer({ total: 3, adultHelp: "answer" }) });
    expect(s.attempts[2]!.helpSnapshot.independence).toBe("E");
    s = await act(s, "submit", { answer: answer({ total: 3, adultHelp: "unknown" }) });
    expect(s.attempts[3]!.helpSnapshot.independence).toBe("E");
    expect(s.attempts[0]!.helpSnapshot.independence).toBe("I");
  });

  it.each([
    ["submit", "math_hint", "P"], ["submit", "answer", "E"],
    ["pause", "math_hint", "P"], ["pause", "answer", "E"],
    ["skip", "math_hint", "P"], ["skip", "answer", "E"],
  ] as const)("persists %s adult %s without later neutral reports erasing %s, across sessions and courses", async (action, adultHelp, level) => {
    let s = await begin();
    const originalId = s.id, reported = answer({ total: 3, adultHelp });
    s = await act(s, action, action === "submit" ? { answer: reported } : { draft: reported });
    if (action === "pause") s = await act(s, "resume");
    if (action !== "skip") {
      s = await act(s, "submit", { answer: answer({ total: 3, adultHelp: "none" }) });
      expect(s.attempts.at(-1)!.helpSnapshot.independence).toBe(level);
      s = await act(s, "submit", { answer: answer({ total: 3, adultHelp: "access_only" }) });
      expect(s.attempts.at(-1)!.helpSnapshot.independence).toBe(level);
    }
    const reports = await db.query<{ question_id: string; exposure_level: string; data: Record<string, unknown>; question_fingerprint: string; graph_fingerprint: string }>("SELECT question_id,exposure_level,data,question_fingerprint,graph_fingerprint FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [originalId]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ question_id: "D01", exposure_level: level, data: { adultHelp, source: "parent_report", action } });
    expect(reports[0]!.question_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(reports[0]!.graph_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    await finish(s);
    s = await begin();
    s = await act(s, "submit", { answer: answer({ total: 3 }) });
    expect(s.attempts[0]!.helpSnapshot).toMatchObject({ independence: level, priorExposureLevel: level, priorQuestionSeen: true, priorGraphSeen: true });
    const courses = new CourseService(db);
    const nextCourse = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courses.confirm(user, set, nextCourse.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    const next = await service.start(user, set, nextCourse.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1 });
    const submitted = await service.act(user, set, next.session.id, { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "submit", answer: answer({ total: 3, adultHelp: "access_only" }) });
    expect(submitted.session.attempts[0]!.helpSnapshot).toMatchObject({ independence: level, priorExposureLevel: level });
  });

  it.each(["submit", "pause", "skip"] as const)("keeps an unknown adult-help report on %s conservative", async (action) => {
    let s = await begin();
    s = await act(s, action, action === "submit" ? { answer: answer({ total: 3, adultHelp: "unknown" }) } : { draft: answer({ adultHelp: "unknown" }) });
    if (action === "pause") s = await act(s, "resume");
    if (action !== "skip") {
      s = await act(s, "submit", { answer: answer({ total: 3 }) });
      expect(s.attempts.at(-1)!.helpSnapshot.independence).toBe("unknown");
    }
    await finish(s);
    s = await begin(); s = await act(s, "submit", { answer: answer({ total: 3 }) });
    expect(s.attempts[0]!.helpSnapshot).toMatchObject({ independence: "unknown", priorExposureLevel: "unknown" });
  });

  it.each(["none", "access_only"] as const)("does not turn a neutral %s pause report into mathematics exposure", async (adultHelp) => {
    let s = await begin();
    s = await act(s, "pause", { draft: answer({ adultHelp }) });
    s = await act(s, "resume"); s = await act(s, "submit", { answer: answer({ total: 3 }) });
    expect(s.attempts[0]!.helpSnapshot.independence).toBe("I");
    expect(await db.query("SELECT id FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [s.id])).toHaveLength(0);
  });

  it.each([
    ["feedback", "P"], ["pending_strategy", "P"],
    ["adult_unknown", "unknown"], ["pending_answer", "unknown"],
  ] as const)("combines prior %s uncertainty with current acknowledged strategy as %s without inventing independence", async (priorKind, expected) => {
    let prior = await begin();
    if (priorKind === "feedback" || priorKind === "adult_unknown") {
      prior = await act(prior, "submit", { answer: answer({ total: 3, adultHelp: priorKind === "adult_unknown" ? "unknown" : "none" }) });
    } else {
      prior = await act(prior, "request_help");
      if (priorKind === "pending_answer") {
        prior = await act(prior, "ack_help", { deliveryId: prior.delivery!.deliveryId });
        prior = await act(prior, "request_help");
        expect(prior.delivery).toMatchObject({ level: "E", status: "issued" });
      } else expect(prior.delivery).toMatchObject({ level: "P", status: "issued" });
    }
    await finish(prior);
    const courses = new CourseService(db);
    const nextCourse = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courses.confirm(user, set, nextCourse.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    const started = await req(startPath(nextCourse.id), "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1 });
    expect(started.status).toBe(201);
    let current: LessonSessionView = (await started.json()).session;
    current = await act(current, "submit", { answer: answer({ total: 3 }) });
    expect(current.attempts[0]!.helpSnapshot).toMatchObject({ acknowledgedLevel: "I", priorExposureLevel: "unknown", independence: "unknown" });
    current = await act(current, "request_help");
    current = await act(current, "ack_help", { deliveryId: current.delivery!.deliveryId });
    current = await act(current, "submit", { answer: answer({ total: 3 }) });
    expect(current.attempts.at(-1)!.helpSnapshot).toMatchObject({ acknowledgedLevel: "P", priorExposureLevel: "unknown", independence: expected });
    expect(current.attempts[0]!.helpSnapshot.independence).toBe("unknown");
  });

  it.each(["submit", "pause", "skip"] as const)("records one adult exposure for a replayed/concurrent %s request and rolls it back on outbox failure", async (action) => {
    const s = await begin(), draft = answer({ total: 3, adultHelp: "answer" });
    const body = { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action, ...(action === "submit" ? { answer: draft } : { draft }) };
    const failing: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: (fn, key) => db.tx((q) => fn({ ...q, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => { if (sql.startsWith("INSERT INTO study_lesson_outbox")) throw Error("synthetic outbox failure"); return q.query<T>(sql, params); } }), key) };
    await expect(new LessonSessionService(failing).act(user, set, s.id, body)).rejects.toThrow("synthetic outbox failure");
    expect(await service.get(user, set, s.id)).toMatchObject({ version: 1, status: "active", currentStep: { id: "D01" }, attempts: [] });
    expect(await db.query("SELECT id FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [s.id])).toHaveLength(0);
    expect((await req(path(s.id) + "/actions/" + body.clientRequestId)).status).toBe(404);
    const pair = await Promise.all([req(path(s.id) + "/actions", "POST", body), req(path(s.id) + "/actions", "POST", body)]);
    expect(pair.map((r) => r.status)).toEqual([200, 200]);
    const a = await pair[0]!.json(), b = await pair[1]!.json();
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(a.session.version).toBe(2);
    expect(b.session.version).toBe(2);
    expect(await db.query("SELECT exposure_level,question_id FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [s.id])).toEqual([{ exposure_level: "E", question_id: "D01" }]);
  });

  it.each(["submit", "pause", "skip"] as const)("reads adult-answer facts already stored by legacy v34 %s events without rewriting history", async (action) => {
    let s = await begin();
    const firstSessionId = s.id, reported = answer({ total: 3, adultHelp: "answer" });
    s = await act(s, action, action === "submit" ? { answer: reported } : { draft: reported });
    // A genuine pre-fix event has the original report in answer_submitted or
    // paused/step_skipped data, but no dedicated adult exposure event.
    await db.query("DELETE FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [s.id]);
    const history = await db.query("SELECT * FROM study_lesson_events WHERE session_id=$1 ORDER BY sequence", [s.id]);
    if (action === "pause") s = await act(s, "resume");
    if (action !== "skip") {
      s = await act(s, "submit", { answer: answer({ total: 3 }) });
      expect(s.attempts.at(-1)!.helpSnapshot.independence).toBe("E");
    }
    expect(await db.query("SELECT * FROM study_lesson_events WHERE session_id=$1 AND sequence<=$2 ORDER BY sequence", [firstSessionId, history.at(-1) && (history.at(-1) as { sequence: number }).sequence])).toEqual(history);
    await finish(s); s = await begin(); s = await act(s, "submit", { answer: answer({ total: 3 }) });
    expect(s.attempts[0]!.helpSnapshot).toMatchObject({ independence: "E", priorExposureLevel: "E" });
  });
  it("treats issued-but-unacknowledged help conservatively and never upgrades an earlier attempt on later ack", async () => {
    let s = await begin();
    s = await act(s, "request_help"); const deliveryId = s.delivery!.deliveryId;
    s = await act(s, "submit", { answer: answer({ total: 3 }) });
    expect(s.attempts[0]!.helpSnapshot).toMatchObject({ pendingDelivery: true, independence: "unknown" });
    s = await act(s, "ack_help", { deliveryId });
    expect(s.attempts[0]!.helpSnapshot.independence).toBe("unknown");
    const record = await service.record(user, set, s.id);
    expect(record.events.filter((e) => e.kind === "help_issued")).toHaveLength(1);
    expect(record.events.filter((e) => e.kind === "help_acknowledged")).toHaveLength(1);
  });
  it("automatically supplies real G02 teaching and requires display acknowledgement before submission or teaching-only advance", async () => {
    let s = await reach("G02");
    expect(s.delivery).toMatchObject({ kind: "instruction", level: "E", status: "issued" });
    expect(s.delivery!.text).toContain("3＋2＋1＝6");
    expect(s.capabilities).toMatchObject({ canSubmit: false, canNext: false });
    const body = { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: "G02", action: "submit", answer: answer({ total: 6 }) };
    expect((await req(path(s.id) + "/actions", "POST", body)).status).toBe(409);
    s = await act(s, "ack_help", { deliveryId: s.delivery!.deliveryId });
    expect(s.capabilities).toMatchObject({ canSubmit: true, canNext: true });
    s = await act(s, "next");
    expect(s.currentStep!.id).toBe("G03");
    expect((await service.record(user, set, s.id)).attempts).toHaveLength(0);
  });
  it("grades endpoint and middle selections separately without asking for a total", async () => {
    let s = await reach("D02");
    s = await act(s, "submit", { answer: answer({ endpointIds: ["G", "E"], betweenIds: ["F"] }) });
    expect(s.attempts[0]!.checks).toEqual({ endpoints: "correct", between: "correct" });
  });
  it("keeps I03 on actual I01 and the child's own previous answer, recording words without machine-judging understanding", async () => {
    let s = await reach("I01");
    s = await act(s, "submit", { answer: answer({ total: 14, text: "我先试着加了" }) });
    s = await act(s, "next");
    expect(s.currentStep).toMatchObject({ id: "I03", responseKind: "explanation", graph: null, context: { questionId: "I01", answer: { total: 14 } } });
    expect(s.currentStep!.context!.step.graph!.positions.map((p) => p.label)).toEqual(["U", "V", "W", "X", "Y", "Z"]);
    expect(JSON.stringify(s.currentStep)).not.toContain("5＋4＋3");
    s = await act(s, "submit", { answer: answer({ text: "我从一个点往右找，再换下一个点。" }) });
    expect(s.attempts[0]!.checks).toEqual({ explanation: "recorded" });
    s = await act(s, "next");
    expect(s).toMatchObject({ status: "completed", currentStep: null });
    expect((await service.record(user, set, s.id)).events.at(-1)!.data.message).toBe("本次记录已保存。");
  });
  it("preserves a paused unsubmitted draft, resumes it and does not grade pause as an error", async () => {
    let s = await begin();
    const draft = answer({ pairs: [{ from: "B", to: "A" }], pairEvents: [{ kind: "add", from: "B", to: "A" }], text: "还在想\n\t先保留", adultHelp: "unknown" });
    s = await act(s, "pause", { draft });
    expect(s).toMatchObject({ status: "paused", draft, attempts: [], feedback: null });
    const reload = (await (await req(path(s.id))).json()).session;
    expect(reload.draft).toEqual(draft);
    s = await act(reload, "resume");
    expect(s).toMatchObject({ status: "active", draft, attempts: [] });
    expect((await service.record(user, set, s.id)).events.find((e) => e.kind === "paused")!.data.draft).toEqual(draft);
  });
  it("replays one action exactly once, supports receipt lookup, and rejects races, changed payloads and stale steps", async () => {
    const s = await begin(), body = { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: "D01", action: "submit", answer: answer({ total: 3 }) };
    const pair = await Promise.all([req(path(s.id) + "/actions", "POST", body), req(path(s.id) + "/actions", "POST", body)]);
    const a = await pair[0]!.json(), b = await pair[1]!.json();
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(a.session.attempts).toHaveLength(1);
    expect((await (await req(path(s.id) + "/actions/" + body.clientRequestId)).json()).receipt.sessionVersion).toBe(2);
    expect((await req(path(s.id) + "/actions", "POST", { ...body, answer: answer({ total: 2 }) })).status).toBe(409);
    expect((await req(path(s.id) + "/actions", "POST", { ...body, clientRequestId: randomUUID() })).status).toBe(409);
    const advanced = await act(a.session, "next");
    expect((await req(path(s.id) + "/actions", "POST", { ...body, clientRequestId: randomUUID(), expectedVersion: advanced.version })).status).toBe(409);
    expect((await req(path(s.id) + "/actions/" + randomUUID())).status).toBe(404);
  });
  it("retains acknowledged answer exposure across completed sessions and across courses, not just a renamed request", async () => {
    let s = await begin();
    s = await act(s, "request_help"); s = await act(s, "ack_help", { deliveryId: s.delivery!.deliveryId });
    s = await act(s, "request_help"); s = await act(s, "ack_help", { deliveryId: s.delivery!.deliveryId });
    const firstId = s.id; await finish(s);
    s = await begin(); expect(s.id).not.toBe(firstId);
    s = await act(s, "submit", { answer: answer({ total: 3 }) });
    expect(s.attempts[0]!.helpSnapshot).toMatchObject({ independence: "E", priorQuestionSeen: true, priorGraphSeen: true, priorExposureLevel: "E" });
    const courses = new CourseService(db), otherCourse = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courses.confirm(user, set, otherCourse.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    const next = await service.start(user, set, otherCourse.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1 });
    const result = await service.act(user, set, next.session.id, { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "submit", answer: answer({ total: 3 }) });
    expect(result.session.attempts[0]!.helpSnapshot.independence).toBe("E");
  });
  it("rejects unconfirmed and foreign sessions, caller conclusions, queries, unsupported methods and oversized requests", async () => {
    const courses = new CourseService(db), draftCourse = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    expect((await req(startPath(draftCourse.id), "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).status).toBe(409);
    const s = await begin();
    for (const url of [path(s.id), path(s.id) + "/record", path(s.id) + "/actions/" + randomUUID()]) expect((await req(url, "GET", undefined, other)).status).toBe(404);
    expect((await req(path(s.id, otherSet), "GET", undefined, other)).status).toBe(404);
    expect((await req(path(s.id) + "/actions", "POST", { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "next", learnerId: randomUUID() })).status).toBe(400);
    expect((await req(path(s.id) + "?userId=" + other)).status).toBe(400);
    expect((await req(startPath() + "?anything=", "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).status).toBe(400);
    expect((await req(path(s.id) + "/actions", "GET")).status).toBe(405);
    expect((await req(startPath(), "GET")).status).toBe(405);
    expect((await req(startPath(), "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1, huge: "x".repeat(1100) })).status).toBe(413);
    expect((await req(path(s.id) + "/actions", "POST", { huge: "x".repeat(66000) })).status).toBe(413);
    expect((await req(path(s.id) + "/actions", "POST", { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "next" }, user, { "X-CSRF-Token": "" })).status).toBe(403);
  });
  it("commits attempts, events, session CAS, receipt and evidence rebuild intent atomically", async () => {
    const s = await begin(), body = { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "submit", answer: answer({ total: 3 }) };
    const failing: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: (fn, key) => db.tx((q) => fn({ ...q, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => { if (sql.startsWith("INSERT INTO study_lesson_outbox")) throw Error("synthetic outbox failure"); return q.query<T>(sql, params); } }), key) };
    await expect(new LessonSessionService(failing).act(user, set, s.id, body)).rejects.toThrow("synthetic outbox failure");
    expect(await service.get(user, set, s.id)).toMatchObject({ version: 1, attempts: [], feedback: null });
    expect(await db.query("SELECT * FROM study_lesson_outbox")).toHaveLength(1);
    expect((await req(path(s.id) + "/actions/" + body.clientRequestId)).status).toBe(404);
    await service.act(user, set, s.id, body);
    expect(await db.query("SELECT * FROM study_lesson_outbox")).toHaveLength(2);
    expect((await new LearnerService(db).get(user)).skills.every((skill) => skill.status === "unobserved")).toBe(true);
    expect(await db.query("SELECT * FROM study_memory_outbox")).toHaveLength(0);
  });
  it("rejects historical rewrites and inactive accounts, and cascades records with account deletion", async () => {
    let s = await begin(); s = await act(s, "submit", { answer: answer({ total: 3 }) });
    await expect(db.query("UPDATE study_lesson_attempts SET response='{}'::jsonb WHERE session_id=$1", [s.id])).rejects.toBeTruthy();
    await expect(db.query("UPDATE study_lesson_events SET kind='fake' WHERE session_id=$1", [s.id])).rejects.toBeTruthy();
    await expect(db.query("UPDATE study_lesson_sessions SET pack_snapshot='{}'::jsonb,version=version+1 WHERE id=$1", [s.id])).rejects.toBeTruthy();
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    expect((await req(path(s.id))).status).toBe(401);
    await db.query("DELETE FROM users WHERE id=$1", [user]);
    for (const table of ["study_lesson_sessions", "study_lesson_attempts", "study_lesson_events", "study_lesson_deliveries", "study_lesson_commands", "study_lesson_outbox"]) expect(await db.query(`SELECT * FROM ${table}`)).toHaveLength(0);
  });
  it("upgrades genuine v33 without changing frozen courses or previous registry history", async () => {
    const courseBefore = await new CourseService(db).get(user, set, courseId);
    await dropAdditionsAfter(db, 33);
    const history = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    expect(history).toHaveLength(33);
    await migrate(db); await migrate(db); await checkMigrations(db);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=33 ORDER BY version")).toEqual(history);
    expect(await new CourseService(db).get(user, set, courseId)).toEqual(courseBefore);
  });
});
