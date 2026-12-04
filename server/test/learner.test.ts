import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { EMPTY_LEARNER_FIELDS, LearnerService, learnerFields } from "../src/services/learner.js";
import { LearningProfileService } from "../src/services/learning-profile.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";

const path = "/v1/study/learner";
const csrf = "l".repeat(43);
const origin = "https://study.clyna.ai";
const fields = {
  nickname: "小禾",
  ageMonths: 80,
  language: "zh-CN" as const,
  readingSupport: "adult_read" as const,
  responseMode: "point" as const,
  sessionMinutes: 8,
  learningGoal: "理解跨过中间标记的线段",
  parentDescription: "通常想先看一个例子；今天也可以自己先试",
  presentationPreference: "example_first" as const,
};
const skills = [
  ["C1", "线段与端点"],
  ["C2", "有序枚举"],
  ["C3", "避免重复"],
  ["C4", "加法汇总"],
  ["C5", "新图迁移"],
].map(([id, label]) => ({ id, label, unit: "segment_counting.v1", status: "unobserved", evidenceCount: 0 }));

describe("single parent-owned learner card API", () => {
  let db: Db;
  let user: string;
  let other: string;
  let service: LearnerService;
  let app: ReturnType<typeof createApp>;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id;
    other = users[1]!.id;
    service = new LearnerService(db);
    app = createApp(db, {
      releaseId: "learner-test",
      rateLimitSecret: new TextEncoder().encode("learner-synthetic-test-rate-limit-00000"),
      sessionFetch: async (_url, init) => Response.json({
        userId: new Headers(init?.headers).get("cookie")?.split("=")[1],
        csrfToken: csrf,
      }),
    });
  }, 30000);
  afterEach(async () => db.close());
  const req = (
    method = "GET",
    body?: unknown,
    who = user,
    url = path,
    extra: Record<string, string> = {},
  ) => app.request(url, {
    method,
    headers: {
      cookie: "__Host-planplan-session=" + who,
      origin,
      "X-PlanPlan-Expected-User": who,
      "X-CSRF-Token": csrf,
      "content-type": "application/json",
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  it("reads empty without seeding facts or capabilities, then saves and rereads a parent-confirmed card", async () => {
    const empty = await req();
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("private, no-store");
    expect(await empty.json()).toEqual({ learner: {
      id: null, version: 0, fields: EMPTY_LEARNER_FIELDS, source: null,
      confirmed: false, updatedAt: null, skills, hypotheses: [],
    } });
    expect(await db.query("SELECT * FROM study_learners")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_learner_card_versions")).toHaveLength(0);
    const response = await req("PATCH", { expectedVersion: 0, fields });
    expect(response.status).toBe(200);
    const saved = (await response.json()).learner;
    expect(saved).toEqual({
      id: expect.stringMatching(/^[a-f0-9-]{36}$/), version: 1, fields,
      source: "parent", confirmed: true, updatedAt: expect.any(String), skills, hypotheses: [],
    });
    expect(new Date(saved.updatedAt).toISOString()).toBe(saved.updatedAt);
    expect((await (await req()).json()).learner).toEqual(saved);
    expect(await db.query("SELECT learner_id,version,fields FROM study_learner_card_versions WHERE user_id=$1", [user]))
      .toEqual([{ learner_id: saved.id, version: 1, fields }]);
  });

  it("serializes concurrent initial creation and later CAS edits without changing learner identity", async () => {
    const initial = await Promise.all([
      req("PATCH", { expectedVersion: 0, fields }),
      req("PATCH", { expectedVersion: 0, fields: { ...fields, nickname: "另一个窗口" } }),
    ]);
    expect(initial.map((r) => r.status).sort()).toEqual([200, 409]);
    const first = await service.get(user);
    expect(first.version).toBe(1);
    expect(await db.query("SELECT id FROM study_learners WHERE user_id=$1", [user])).toHaveLength(1);
    const edited = await Promise.all([
      req("PATCH", { expectedVersion: 1, fields: { ...fields, learningGoal: "甲" } }),
      req("PATCH", { expectedVersion: 1, fields: { ...fields, learningGoal: "乙" } }),
    ]);
    expect(edited.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await service.get(user)).toMatchObject({ id: first.id, version: 2, skills, hypotheses: [] });
    expect(await db.query("SELECT version FROM study_learner_card_versions WHERE user_id=$1 ORDER BY version", [user]))
      .toEqual([{ version: 1 }, { version: 2 }]);
  });

  it("isolates two accounts and rejects caller IDs, facts about capabilities, and all query parameters", async () => {
    const a = (await (await req("PATCH", { expectedVersion: 0, fields })).json()).learner;
    expect((await (await req("GET", undefined, other)).json()).learner.id).toBeNull();
    for (const extra of [{ userId: user }, { learnerId: a.id }, { id: a.id }, { source: "parent" }, { confirmed: true }, { skills }, { hypotheses: ["谨慎型"] }]) {
      expect((await req("PATCH", { expectedVersion: 0, fields, ...extra }, other)).status).toBe(400);
    }
    expect((await req("PATCH", { expectedVersion: 0, fields: { ...fields, userId: user } }, other)).status).toBe(400);
    for (const query of ["?userId=" + user, "?learnerId=" + a.id, "?anything=", "?version=0&version=1"]) {
      expect((await req("GET", undefined, other, path + query)).status).toBe(400);
      expect((await req("PATCH", { expectedVersion: 0, fields }, other, path + query)).status).toBe(400);
    }
    const b = (await (await req("PATCH", { expectedVersion: 0, fields: { ...fields, nickname: "账户乙" } }, other)).json()).learner;
    expect(b.id).not.toBe(a.id);
    expect((await (await req()).json()).learner).toEqual(a);
    expect((await req("GET", undefined, other, path + "/" + a.id)).status).toBe(404);
  });

  it("requires login, matching account, Origin, CSRF and an active shared identity", async () => {
    expect((await app.request(path)).status).toBe(401);
    for (const extra of [{ "X-CSRF-Token": "" }, { origin: "https://evil.test" }] as Record<string, string>[]) {
      expect((await req("PATCH", { expectedVersion: 0, fields }, user, path, extra)).status).toBe(403);
    }
    expect((await req("PATCH", { expectedVersion: 0, fields }, user, path, { "X-PlanPlan-Expected-User": other })).status).toBe(409);
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    expect((await req()).status).toBe(401);
    expect((await req("PATCH", { expectedVersion: 0, fields })).status).toBe(401);
    await expect(service.get(user)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(db.query("INSERT INTO study_learners(user_id,version,fields,source,confirmed) VALUES($1,1,$2,'parent',true)", [user, JSON.stringify(fields)])).rejects.toBeTruthy();
    expect(await db.query("SELECT * FROM study_learners")).toHaveLength(0);
  });

  it("requires complete strictly typed fields and rejects invalid lengths, numbers, text, and methods", async () => {
    const invalid = [
      { expectedVersion: -1, fields }, { expectedVersion: 0.5, fields },
      { expectedVersion: 2147483647, fields }, { expectedVersion: "0", fields },
      { expectedVersion: 0, fields: {} }, { fields },
      ...[
        { nickname: "x".repeat(41) }, { ageMonths: -1 }, { ageMonths: 1201 }, { ageMonths: 80.5 },
        { sessionMinutes: 4 }, { sessionMinutes: 61 }, { sessionMinutes: 5.5 }, { sessionMinutes: "10" },
        { language: "fr" }, { readingSupport: "unknown" }, { responseMode: "click" },
        { presentationPreference: "visual_learner" }, { learningGoal: "x".repeat(1001) },
        { parentDescription: "x".repeat(1001) }, { nickname: null },
        { learningGoal: "x\u0000y" }, { nickname: "x\u0001y" },
        { parentDescription: "x\u007fy" }, { parentDescription: "x\u0085y" },
        { parentDescription: "x\u000by" }, { parentDescription: "x\ry" },
        { nickname: "x\ny" }, { nickname: "x\ty" },
        { nickname: "x\ud800y" }, { learningGoal: "x\udfffy" },
      ].map((edit) => ({ expectedVersion: 0, fields: { ...fields, ...edit } })),
    ];
    for (const body of invalid) expect((await req("PATCH", body)).status, JSON.stringify(body)).toBe(400);
    expect((await req("POST", {})).status).toBe(405);
    expect((await req("DELETE")).status).toBe(405);
    expect((await req("PATCH", { expectedVersion: 0, fields: { ...fields, parentDescription: "x".repeat(17000) } })).status).toBe(413);
    expect(await db.query("SELECT * FROM study_learners")).toHaveLength(0);
  });

  it("accepts unknown values, supported enum choices and boundary values without inferring skills", async () => {
    expect(learnerFields.parse({ ...fields, nickname: "孩子🌱", ageMonths: 0, sessionMinutes: 5 })).toMatchObject({ nickname: "孩子🌱", ageMonths: 0, sessionMinutes: 5 });
    const first = await req("PATCH", { expectedVersion: 0, fields: {
      ...fields, nickname: "x".repeat(40), ageMonths: 1200, sessionMinutes: 60,
      language: "en", readingSupport: "self_read", responseMode: "write",
      presentationPreference: "concise", learningGoal: "数".repeat(1000), parentDescription: "问".repeat(1000),
    } });
    expect(first.status).toBe(200);
    const id = (await first.json()).learner.id;
    expect((await req("PATCH", { expectedVersion: 1, fields: { ...fields, responseMode: "speak", presentationPreference: "try_first" } })).status).toBe(200);
    const cleared = await req("PATCH", { expectedVersion: 2, fields: EMPTY_LEARNER_FIELDS });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).learner).toMatchObject({ id, version: 3, fields: EMPTY_LEARNER_FIELDS, source: "parent", confirmed: true, skills, hypotheses: [] });
  });

  it("preserves multiline parent words and tabs while normalizing CRLF to LF", async () => {
    const input = {
      ...fields,
      learningGoal: "先自己试\t找线段\r\n再检查有没有重复",
      parentDescription: "  昨天说：我想自己试🌱\r\n\t今天想先看一个例子\n  ",
    };
    const normalized = {
      ...input,
      learningGoal: input.learningGoal.replace(/\r\n/g, "\n"),
      parentDescription: input.parentDescription.replace(/\r\n/g, "\n"),
    };
    const response = await req("PATCH", { expectedVersion: 0, fields: input });
    expect(response.status).toBe(200);
    expect((await response.json()).learner.fields).toEqual(normalized);
    expect((await (await req()).json()).learner.fields).toEqual(normalized);
    expect(await db.query("SELECT fields FROM study_learner_card_versions WHERE user_id=$1", [user])).toEqual([{ fields: normalized }]);
  });

  it("keeps history immutable and owned, and cascades learner state on account deletion", async () => {
    const card = await service.edit(user, { expectedVersion: 0, fields });
    await service.edit(user, { expectedVersion: 1, fields: { ...fields, nickname: "新称呼" } });
    await expect(db.exec("UPDATE study_learner_card_versions SET fields='{}'::jsonb")).rejects.toBeTruthy();
    await expect(db.query("UPDATE study_learners SET user_id=$2,version=version+1 WHERE id=$1", [card.id, other])).rejects.toBeTruthy();
    await expect(db.query("INSERT INTO study_learner_card_versions(learner_id,user_id,version,fields,source,confirmed) VALUES($1,$2,3,$3,'parent',true)", [card.id, other, JSON.stringify(fields)])).rejects.toBeTruthy();
    expect(await db.query("SELECT fields FROM study_learner_card_versions WHERE learner_id=$1 AND version=1", [card.id])).toEqual([{ fields }]);
    await db.query("DELETE FROM users WHERE id=$1", [user]);
    expect(await db.query("SELECT * FROM study_learners")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_learner_card_versions")).toHaveLength(0);
  });

  it("rolls back the current card when saving its immutable history fails", async () => {
    const original = await service.edit(user, { expectedVersion: 0, fields });
    const failing: Db = {
      query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db),
      tx: (fn, key) => db.tx((q) => fn({
        ...q,
        query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
          if (sql.includes("INSERT INTO study_learner_card_versions")) throw new Error("synthetic history failure");
          return q.query<T>(sql, params);
        },
      }), key),
    };
    await expect(new LearnerService(failing).edit(user, { expectedVersion: 1, fields: { ...fields, nickname: "不应保存" } })).rejects.toThrow("synthetic history failure");
    expect(await service.get(user)).toEqual(original);
    expect(await db.query("SELECT version FROM study_learner_card_versions WHERE user_id=$1", [user])).toEqual([{ version: 1 }]);
  });

  it("keeps legacy learning-profile behavior and its Letta projection completely separate", async () => {
    await db.query("INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,1,'active')", [user]);
    const profileService = new LearningProfileService(db);
    const old = await profileService.edit(user, { expectedVersion: 0, fields: {
      goal: "旧账号目标", dailyMinutes: 30, language: "en", explanationStyle: "examples_first",
    } });
    const before = await db.query("SELECT * FROM study_memory_outbox WHERE user_id=$1", [user]);
    expect(before).toHaveLength(1);
    expect((await service.get(user)).fields).toEqual(EMPTY_LEARNER_FIELDS);
    await service.edit(user, { expectedVersion: 0, fields });
    expect(await profileService.get(user)).toEqual(old);
    expect((await (await req("GET", undefined, user, "/v1/study/learning-profile")).json()).profile).toEqual(old);
    expect(await db.query("SELECT * FROM study_memory_outbox WHERE user_id=$1", [user])).toEqual(before);
    expect(await db.query("SELECT * FROM study_memory_candidates WHERE user_id=$1", [user])).toHaveLength(0);
  });

  it("appends v32 to a genuine v31 database without changing old data or migration history", async () => {
    const profile = new LearningProfileService(db);
    const old = await profile.edit(user, { expectedVersion: 0, fields: { goal: "保留", dailyMinutes: 15, language: null, explanationStyle: null } });
    await dropAdditionsAfter(db, 31);
    const history = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    expect(history).toHaveLength(31);
    await migrate(db);
    await migrate(db);
    await checkMigrations(db);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=31 ORDER BY version")).toEqual(history);
    expect(await db.query("SELECT version,name,adopted FROM studyc_schema_migrations WHERE version=32"))
      .toEqual([{ version: 32, name: "studyc_single_learner_cards", adopted: false }]);
    expect(await profile.get(user)).toEqual(old);
    expect(await service.get(user)).toMatchObject({ id: null, version: 0, skills, hypotheses: [] });
  });

  it.each([
    "DROP TRIGGER immutable_history ON study_learner_card_versions",
    "ALTER FUNCTION studyc_learner_guard() SECURITY DEFINER",
    "CREATE OR REPLACE FUNCTION studyc_learner_guard() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql",
  ])("detects learner schema drift without silently repairing it: %s", async (sql) => {
    await checkMigrations(db);
    await db.exec(sql);
    await expect(checkMigrations(db)).rejects.toThrow("drift");
    await expect(migrate(db)).rejects.toThrow("drift");
  });
});
