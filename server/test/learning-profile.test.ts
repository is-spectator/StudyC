import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import {
  LearningProfileService,
  EMPTY_PROFILE,
} from "../src/services/learning-profile.js";
import { openTestDb, dropAdditionsAfter } from "./database.js";
const path = "/v1/study/learning-profile",
  csrf = "p".repeat(43),
  origin = "https://study.clyna.ai";
const fields = {
  goal: "掌握核心概念",
  dailyMinutes: 30 as const,
  language: "zh-CN" as const,
  explanationStyle: "examples_first" as const,
};
describe("confirmed versioned learning profiles", () => {
  let db: Db,
    user: string,
    other: string,
    service: LearningProfileService,
    app: ReturnType<typeof createApp>;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>(
      "INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id",
    );
    user = users[0]!.id;
    other = users[1]!.id;
    service = new LearningProfileService(db);
    app = createApp(db, {
      releaseId: "profile-test",
      rateLimitSecret: new TextEncoder().encode(
        "profile-synthetic-test-rate-limit-00000",
      ),
      sessionFetch: async (_url, init) =>
        Response.json({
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
    extra: Record<string, string> = {},
    url = path,
  ) =>
    app.request(url, {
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
  it("reads an unconfirmed empty profile without side effects, then persists only user-confirmed fields", async () => {
    expect(await service.get(user)).toMatchObject({
      version: 0,
      fields: EMPTY_PROFILE,
      source: null,
      confirmed: false,
    });
    expect(
      await db.query("SELECT * FROM study_learning_profiles"),
    ).toHaveLength(0);
    const response = await req("PATCH", { expectedVersion: 0, fields });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).profile).toMatchObject({
      version: 1,
      fields,
      source: "user",
      confirmed: true,
    });
    const reread = (await (await req()).json()).profile;
    expect(reread.fields).toEqual(fields);
    expect(
      await db.query(
        "SELECT * FROM study_learning_profile_versions WHERE user_id=$1",
        [user],
      ),
    ).toHaveLength(1);
  });
  it("prevents two concurrent windows silently overwriting the same version", async () => {
    await service.edit(user, { expectedVersion: 0, fields });
    const results = await Promise.all([
      req("PATCH", { expectedVersion: 1, fields: { ...fields, goal: "甲" } }),
      req("PATCH", { expectedVersion: 1, fields: { ...fields, goal: "乙" } }),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await service.get(user)).version).toBe(2);
    expect(
      await db.query(
        "SELECT * FROM study_learning_profile_versions WHERE user_id=$1",
        [user],
      ),
    ).toHaveLength(2);
  });
  it("does not expose or edit another account and rejects caller authorization fields", async () => {
    await service.edit(user, { expectedVersion: 0, fields });
    expect(
      (await (await req("GET", undefined, other)).json()).profile.version,
    ).toBe(0);
    expect(
      (await req("PATCH", { expectedVersion: 0, fields, userId: user }, other))
        .status,
    ).toBe(400);
    expect(
      (await req("GET", undefined, other, {}, path + "?userId=" + user)).status,
    ).toBe(400);
    expect(
      (await req("PATCH", { expectedVersion: 0, fields }, other)).status,
    ).toBe(200);
    expect((await service.get(user)).version).toBe(1);
  });
  it("requires login, expected account, CSRF and Origin before mutations", async () => {
    expect((await app.request(path)).status).toBe(401);
    for (const extra of [
      { "X-CSRF-Token": "" },
      { origin: "https://evil.test" },
    ] as Record<string, string>[])
      expect(
        (await req("PATCH", { expectedVersion: 0, fields }, user, extra))
          .status,
      ).toBe(403);
    expect(
      (
        await req("PATCH", { expectedVersion: 0, fields }, user, {
          "X-PlanPlan-Expected-User": other,
        })
      ).status,
    ).toBe(409);
    expect((await service.get(user)).version).toBe(0);
  });
  it("rejects invalid, unconfirmed, oversized and unsupported fields and methods", async () => {
    for (const body of [
      { expectedVersion: 0, fields: { ...fields, goal: "x".repeat(1001) } },
      { expectedVersion: 0, fields: { ...fields, dailyMinutes: 1000 } },
      { expectedVersion: -1, fields },
      { expectedVersion: 0, fields: { ...fields, language: "fr" } },
      { expectedVersion: 0, fields: { ...fields, source: "inferred" } },
      { expectedVersion: 0, fields, confirmed: false },
      { expectedVersion: 0, fields: { ...fields, goal: "a\u0000b" } },
    ])
      expect((await req("PATCH", body)).status).toBe(400);
    expect((await req("POST", {})).status).toBe(405);
    expect(
      (
        await req("PATCH", {
          expectedVersion: 0,
          fields: { ...fields, goal: "x".repeat(9000) },
        })
      ).status,
    ).toBe(413);
  });
  it("keeps historical versions immutable and removes all profile state with the account", async () => {
    await service.edit(user, { expectedVersion: 0, fields });
    await service.edit(user, {
      expectedVersion: 1,
      fields: { ...fields, goal: "新目标" },
    });
    await expect(
      db.exec("UPDATE study_learning_profile_versions SET fields='{}'::jsonb"),
    ).rejects.toBeTruthy();
    expect(
      (
        await db.query<{ fields: unknown }>(
          "SELECT fields FROM study_learning_profile_versions WHERE user_id=$1 AND version=1",
          [user],
        )
      )[0]!.fields,
    ).toEqual(fields);
    await db.query("DELETE FROM users WHERE id=$1", [user]);
    expect(
      await db.query("SELECT * FROM study_learning_profiles"),
    ).toHaveLength(0);
    expect(
      await db.query("SELECT * FROM study_learning_profile_versions"),
    ).toHaveLength(0);
    await expect(service.get(user)).rejects.toMatchObject({
      code: "unauthorized",
    });
  });
  it("upgrades genuine v22 history, validates repeat migration and rejects drift", async () => {
    await dropAdditionsAfter(db, 22);
    const history = await db.query("SELECT * FROM studyc_schema_migrations");
    await migrate(db);
    await migrate(db);
    await checkMigrations(db);
    expect(
      await db.query(
        "SELECT * FROM studyc_schema_migrations WHERE version<=22",
      ),
    ).toEqual(history);
    await db.exec(
      "DROP TRIGGER immutable_history ON study_learning_profile_versions",
    );
    await expect(checkMigrations(db)).rejects.toThrow("drift");
  });
});
