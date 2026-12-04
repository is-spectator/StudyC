import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { CourseService } from "../src/services/courses.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { createStudySet } from "../src/services/study-data.js";
import { TrashService } from "../src/services/trash.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";
const csrf = "c".repeat(43), origin = "https://study.clyna.ai";

describe("parent-reviewed immutable course API", () => {
  let db: Db, user: string, other: string, set: string, otherSet: string;
  let service: CourseService, app: ReturnType<typeof createApp>;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "家长工作区" })).studySet.id;
    otherSet = (await createStudySet(db, other, { clientRequestId: randomUUID(), title: "另一账户" })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    service = new CourseService(db);
    app = createApp(db, { releaseId: "course-test", rateLimitSecret: new TextEncoder().encode("course-synthetic-test-rate-limit-00000"), sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
  }, 30000);
  afterEach(async () => db.close());
  const root = (id = set) => `/v1/study/sets/${id}/courses`;
  const input = (clientRequestId = randomUUID(), expectedLearnerVersion = 1) => ({ clientRequestId, templateId: "segment-counting-v1", expectedLearnerVersion });
  const req = (url: string, method = "GET", body?: unknown, who = user, extra: Record<string, string> = {}) => app.request(url, { method, headers: { cookie: "__Host-planplan-session=" + who, origin, "X-PlanPlan-Expected-User": who, "X-CSRF-Token": csrf, "content-type": "application/json", ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const build = async () => {
    const response = await req(root(), "POST", input());
    expect(response.status).toBe(201);
    return (await response.json()).course;
  };

  it("creates a frozen reviewed template and complete parent preview without pretending to adapt uploads", async () => {
    expect(await (await req(root())).json()).toEqual({ items: [] });
    const course = await build();
    expect(course).toMatchObject({ version: 1, learnerCardVersion: 1, templateId: "segment-counting-v1", sourceKind: "reviewed_template", status: "draft", confirmedAt: null });
    expect(course.preview.steps).toHaveLength(16);
    expect(course.preview.recommendedQuestionIds).toHaveLength(7);
    expect(course.preview.steps.find((s: { id: string }) => s.id === "G04").graph.positions).toHaveLength(11);
    expect(course.preview.adaptationNote).toContain("不是上传资料自动生成");
    expect((await (await req(root() + "/" + course.id)).json()).course).toEqual(course);
    const list = await (await req(root())).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty("preview");
    expect(await db.query("SELECT version FROM study_course_versions WHERE course_id=$1", [course.id])).toEqual([{ version: 1 }]);
    expect(await db.query("SELECT * FROM study_generation_jobs")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_plans")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_memory_outbox")).toHaveLength(0);
  });
  it("requires a saved learner and current card version without modifying historical bindings later", async () => {
    const missing = await req(root(otherSet), "POST", input(), other);
    expect(missing.status).toBe(409);
    expect((await missing.json()).error).toMatchObject({ code: "job_conflict" });
    expect((await req(root(), "POST", input(randomUUID(), 2))).status).toBe(409);
    const course = await build();
    await new LearnerService(db).edit(user, { expectedVersion: 1, fields: { ...EMPTY_LEARNER_FIELDS, nickname: "新称呼" } });
    expect((await service.get(user, set, course.id)).learnerCardVersion).toBe(1);
    expect((await req(root(), "POST", input())).status).toBe(409);
    expect((await req(root(), "POST", input(randomUUID(), 2))).status).toBe(201);
  });
  it("replays concurrent creation exactly once and rejects a reused key with different input or action", async () => {
    const body = input();
    const responses = await Promise.all([req(root(), "POST", body), req(root(), "POST", body)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const a = (await responses[0]!.json()).course, b = (await responses[1]!.json()).course;
    expect(a).toEqual(b);
    expect(await db.query("SELECT id FROM study_courses")).toHaveLength(1);
    expect((await req(root(), "POST", { ...body, expectedLearnerVersion: 2 })).status).toBe(409);
    expect((await req(root() + "/" + a.id + "/confirm", "POST", { clientRequestId: body.clientRequestId, expectedVersion: 1 })).status).toBe(409);
  });
  it("confirms once, keeps content version unchanged and replays both old and new confirmation keys", async () => {
    const createBody = input();
    const course = (await (await req(root(), "POST", createBody)).json()).course;
    const endpoint = root() + "/" + course.id + "/confirm";
    expect((await req(endpoint, "POST", { clientRequestId: randomUUID(), expectedVersion: 2 })).status).toBe(409);
    const body = { clientRequestId: randomUUID(), expectedVersion: 1 };
    const pair = await Promise.all([req(endpoint, "POST", body), req(endpoint, "POST", body)]);
    expect(pair.map((r) => r.status)).toEqual([200, 200]);
    const first = await pair[0]!.json(), second = await pair[1]!.json();
    expect(first.course).toEqual(second.course);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(first.course).toMatchObject({ status: "confirmed", version: 1, confirmedAt: expect.any(String) });
    const nextKey = await (await req(endpoint, "POST", { ...body, clientRequestId: randomUUID() })).json();
    expect(nextKey).toEqual({ course: first.course, replayed: true });
    expect((await (await req(root(), "POST", createBody)).json()).course.status).toBe("confirmed");
    expect(await db.query("SELECT version FROM study_course_versions")).toEqual([{ version: 1 }]);
  });
  it("serves only the already-presented current student step and never leaks a future task or adult case", async () => {
    const course = await build();
    const prefix = root() + "/" + course.id + "/versions/1/steps/";
    expect((await req(prefix + "I01")).status).toBe(409);
    await req(root() + "/" + course.id + "/confirm", "POST", { clientRequestId: randomUUID(), expectedVersion: 1 });
    expect((await req(prefix+'D01')).status).toBe(409);
    const started=await req(root()+'/'+course.id+'/sessions','POST',{clientRequestId:randomUUID(),expectedCourseVersion:1});
    expect(started.status).toBe(201);
    for (const id of ['D01']) {
      const response = await req(prefix + id);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = await response.json();
      expect(Object.keys(body)).toEqual(["step"]);
      expect(body.step.id).toBe(id);
      expect(Object.keys(body.step).sort()).toEqual(["graph", "id", "kind", "prompt", "questionId", "scaffold", "title", "usesPreviousGraph"]);
      expect(JSON.stringify(body)).not.toMatch(/"(?:teacher|answer|expected|total|pairs|parentScript|teacherCases|helpRule)"/);
    }
    for(const id of ['D02','G05','I01','I02'])expect((await req(prefix+id)).status).toBe(404);
    for (const id of ["R03", "X01", "X02", "X03", "ALL", "I05"]) expect((await req(prefix + id)).status).toBe(404);
    expect((await req(prefix.replace("/versions/1/", "/versions/2/") + "D01")).status).toBe(404);
  });
  it("rejects foreign account/set/course requests and caller ownership fields", async () => {
    const course = await build();
    for (const url of [root(), root() + "/" + course.id, root() + "/" + course.id + "/versions/1/steps/D01"]) expect((await req(url, "GET", undefined, other)).status).toBe(404);
    expect((await req(root(otherSet) + "/" + course.id, "GET", undefined, other)).status).toBe(404);
    expect((await req(root(otherSet) + "/" + course.id + "/confirm", "POST", { clientRequestId: randomUUID(), expectedVersion: 1 }, other)).status).toBe(404);
    for (const extra of [{ userId: other }, { learnerId: randomUUID() }, { sourceKind: "generated" }, { status: "confirmed" }, { content: {} }]) expect((await req(root(), "POST", { ...input(), ...extra })).status).toBe(400);
    expect((await req(root() + "/" + course.id + "/confirm", "POST", { clientRequestId: randomUUID(), expectedVersion: 1, confirmed: true })).status).toBe(400);
  });
  it("enforces no-query, methods, body limits and session mutation protections", async () => {
    const course = await build(), detail = root() + "/" + course.id;
    for (const url of [root(), detail, detail + "/confirm", detail + "/versions/1/steps/D01"]) {
      const method = url.endsWith("confirm") ? "POST" : "GET";
      expect((await req(url + "?anything=", method, method === "POST" ? { clientRequestId: randomUUID(), expectedVersion: 1 } : undefined)).status).toBe(400);
    }
    expect((await req(root(), "PATCH", {})).status).toBe(405);
    expect((await req(detail, "DELETE")).status).toBe(405);
    expect((await req(detail + "/confirm", "GET")).status).toBe(405);
    expect((await req(detail + "/versions/1/steps/D01", "POST", {})).status).toBe(405);
    expect((await app.request(root())).status).toBe(401);
    expect((await req(root(), "POST", input(), user, { "X-CSRF-Token": "" })).status).toBe(403);
    expect((await req(root(), "POST", input(), user, { origin: "https://evil.test" })).status).toBe(403);
    expect((await req(root(), "POST", input(), user, { "X-PlanPlan-Expected-User": other })).status).toBe(409);
    expect((await req(root(), "POST", { ...input(), huge: "x".repeat(17000) })).status).toBe(413);
    expect((await req(detail + "/confirm", "POST", { clientRequestId: randomUUID(), expectedVersion: 1, huge: "x".repeat(1100) })).status).toBe(413);
    for (const body of [{ ...input(), templateId: "other" }, { ...input(), expectedLearnerVersion: 0 }, { ...input(), expectedLearnerVersion: "1" }, { ...input(), clientRequestId: "bad" }]) expect((await req(root(), "POST", body)).status).toBe(400);
  });
  it("rejects trashed sets and inactive accounts without changing frozen content", async () => {
    const course = await build();
    await new TrashService(db).change(user, set, { clientRequestId: randomUUID(), version: 0, deleted: true });
    expect((await req(root() + "/" + course.id)).status).toBe(404);
    expect((await req(root(), "POST", input())).status).toBe(404);
    await new TrashService(db).change(user, set, { clientRequestId: randomUUID(), version: 1, deleted: false });
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    expect((await req(root() + "/" + course.id)).status).toBe(401);
    expect((await req(root() + "/" + course.id + "/confirm", "POST", { clientRequestId: randomUUID(), expectedVersion: 1 })).status).toBe(401);
  });
  it("enforces immutable content, owner bindings and atomic receipts in the database", async () => {
    const course = await build();
    await expect(db.query("UPDATE study_course_versions SET content_snapshot='{}'::jsonb WHERE course_id=$1", [course.id])).rejects.toBeTruthy();
    await expect(db.query("UPDATE study_courses SET learner_id=$2 WHERE id=$1", [course.id, randomUUID()])).rejects.toBeTruthy();
    await expect(db.query("UPDATE study_course_commands SET action='confirm' WHERE course_id=$1", [course.id])).rejects.toBeTruthy();
    await expect(db.query("INSERT INTO study_course_commands(user_id,client_request_id,study_set_id,course_id,action,request_digest) VALUES($1,$2,$3,$4,'create',repeat('a',64))", [other, randomUUID(), otherSet, course.id])).rejects.toBeTruthy();
    const before = await db.query("SELECT * FROM study_course_versions");
    await service.confirm(user, set, course.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    expect(await db.query("SELECT * FROM study_course_versions")).toEqual(before);
    await expect(db.query("UPDATE study_courses SET status='draft',confirmed_at=NULL WHERE id=$1", [course.id])).rejects.toBeTruthy();
  });
  it("rolls back a course and its snapshot if recording the command fails", async () => {
    const failing: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: (fn, key) => db.tx((q) => fn({ ...q, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => { if (sql.startsWith("INSERT INTO study_course_commands")) throw Error("synthetic receipt failure"); return q.query<T>(sql, params); } }), key) };
    await expect(new CourseService(failing).create(user, set, input())).rejects.toThrow("synthetic receipt failure");
    expect(await db.query("SELECT * FROM study_courses")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_course_versions")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_course_commands")).toHaveLength(0);
  });
  it("rolls back confirmation if its receipt cannot be committed", async () => {
    const course = await build();
    const failing: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: (fn, key) => db.tx((q) => fn({ ...q, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => { if (sql.startsWith("INSERT INTO study_course_commands")) throw Error("synthetic receipt failure"); return q.query<T>(sql, params); } }), key) };
    await expect(new CourseService(failing).confirm(user, set, course.id, { clientRequestId: randomUUID(), expectedVersion: 1 })).rejects.toThrow("synthetic receipt failure");
    expect(await service.get(user, set, course.id)).toMatchObject({ status: "draft", confirmedAt: null });
    expect(await db.query("SELECT action FROM study_course_commands")).toEqual([{ action: "create" }]);
  });
  it("cascades all course state on account deletion", async () => {
    await build();
    await db.query("DELETE FROM users WHERE id=$1", [user]);
    for (const table of ["study_courses", "study_course_versions", "study_course_commands"]) expect(await db.query(`SELECT * FROM ${table}`)).toHaveLength(0);
  });
  it("upgrades genuine v32 and preserves its history, learner card and repeat migration", async () => {
    const learner = await new LearnerService(db).get(user);
    await dropAdditionsAfter(db, 32);
    const history = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    expect(history).toHaveLength(32);
    await migrate(db); await migrate(db); await checkMigrations(db);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=32 ORDER BY version")).toEqual(history);
    expect(await new LearnerService(db).get(user)).toEqual(learner);
    expect(await service.list(user, set)).toEqual({ items: [] });
  });
  it.each(["DROP TRIGGER course_guard ON study_course_versions", "ALTER FUNCTION studyc_course_guard() SECURITY DEFINER", "ALTER TABLE study_courses DROP CONSTRAINT study_course_current_version"])('detects v33 drift: %s', async (sql) => {
    await db.exec(sql);
    await expect(checkMigrations(db)).rejects.toThrow("drift");
    await expect(migrate(db)).rejects.toThrow("drift");
  });
});
