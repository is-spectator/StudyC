import { randomUUID, createHash } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import type { Db } from "../src/db/db.js";
import { openTestDb, dropAdditionsAfter } from "./database.js";
import { migrate, checkMigrations, LEARNING_MIGRATIONS } from "../src/db/migrations.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  UNKNOWN_USAGE,
  type GenerationProviderConfig,
  type OutlineResult,
} from "../src/generation/types.js";
import { SlimPlanService } from "../src/services/slim-plans.js";
import { PlanService } from "../src/services/plans.js";
import {
  createStudySet,
  createTextMaterial,
  updateTextMaterial,
} from "../src/services/study-data.js";
import { createApp } from "../src/api/app.js";
import { createOpenRouterGenerationProvider } from "../src/generation/provider.js";
const provider: GenerationProviderConfig = {
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  model: "fixture/model",
  outputMode: "strict",
  maxOutputTokens: 1000,
  timeoutMs: 1000,
  providerOnly: [],
};
const text =
  "水循环是水在海洋、陆地和大气之间不断转移的过程。太阳辐射为水的蒸发提供能量。城市不透水路面会减少雨水下渗，增加暴雨期间的地表径流。";
describe("Slim upload → source-grounded daily plan", () => {
  let db: Db,
    store: GenerationStore,
    api: SlimPlanService,
    user: string,
    bob: string,
    set: string,
    material: string;
  beforeAll(async () => {
    db = await openTestDb();
  }, 30000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.query(
      "UPDATE study_generation_attempts SET status='cancelled',finished_at=now(),lease_token=NULL,lease_expires_at=NULL WHERE status IN('queued','running')",
    );
    await db.query(
      "UPDATE study_generation_jobs SET status='cancelled',result=NULL WHERE status IN('queued','running')",
    );
    user = (
      await db.query<{ id: string }>(
        "INSERT INTO users DEFAULT VALUES RETURNING id",
      )
    )[0]!.id;
    bob = (
      await db.query<{ id: string }>(
        "INSERT INTO users DEFAULT VALUES RETURNING id",
      )
    )[0]!.id;
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "Slim 学习空间",
      })
    ).studySet.id;
    material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "水循环笔记",
        body: text,
      })
    ).material.id;
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, provider, {
      excerptSources: true,
    });
    api = new SlimPlanService(db, store);
  });
  const input = () => ({
    clientRequestId: randomUUID(),
    goal: "弄懂过程与实际应用",
    days: 3,
    dailyMinutes: 30,
    startDate: "2026-11-30",
    sources: [{ materialId: material, version: 1 }],
  });
  async function succeed() {
    const claim = (await store.claim())!,
      quote = claim.snapshot.sources[0]!.body.slice(0, 24),
      result: OutlineResult = {
        schemaVersion: 1,
        title: "从水循环到城市雨水",
        points: [0, 1, 2].map((i) => ({
          text: [
            "解释水循环发生在哪里，并说明水如何转移。",
            "找出蒸发与太阳辐射之间的关系。",
            "用不透水路面解释城市径流的变化。",
          ][i]!,
          citations: [
            {
              sourceId: "s1",
              materialId: material,
              version: 1,
              quote,
              start: 0,
              end: quote.length,
              page: null,
            },
          ],
        })),
      };
    await store.settle(claim, {
      status: "succeeded",
      result,
      errorCode: null,
      usage: UNKNOWN_USAGE,
    });
    return claim;
  }
  it("retains exact intent, source version and real generation policy", async () => {
    const request = input(),
      first = await api.create(user, set, request);
    expect(first.build.job).toMatchObject({
      status: "queued",
      kind: "study_outline",
      config: { learningGoal: request.goal, pointCount: 3 },
    });
    await updateTextMaterial(db, user, set, material, {
      version: 1,
      body: "后来编辑的文字。",
    });
    expect((await api.create(user, set, request)).build.id).toBe(
      first.build.id,
    );
    expect((await store.usage(user)).requests).toBe(1);
    await expect(
      api.create(user, set, { ...request, dailyMinutes: 60 }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(
      (await api.get(user, set, first.build.id)).job.inputSnapshot!.sources[0]!
        .body,
    ).toBe(text);
  });
  it("atomically saves daily source links, dates and stable task order; replay preserves progress", async () => {
    const built = await api.create(user, set, input());
    await succeed();
    const first = await api.save(user, set, built.build.id);
    expect(first.build.planId).toBeTruthy();
    expect(first.build.taskIds).toHaveLength(3);
    const plans = new PlanService(db),
      tasks = await plans.tasks(user, set, first.build.planId!);
    const ordered = first.build.taskIds.map(
      (id) => tasks.items.find((t) => t.id === id)!,
    );
    expect(ordered.map((t) => t.dueDate)).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(ordered.every((t) => t.activity?.id === material)).toBe(true);
    await plans.editTask(user, set, first.build.planId!, ordered[0]!.id, {
      clientRequestId: randomUUID(),
      version: 1,
      manualCompleted: true,
    });
    const replay = await api.save(user, set, built.build.id);
    expect(replay.replayed).toBe(true);
    expect(replay.build.taskIds).toEqual(first.build.taskIds);
    expect(
      (await plans.tasks(user, set, first.build.planId!)).items.filter(
        (t) => t.manualCompletedAt,
      ),
    ).toHaveLength(1);
    expect(
      await db.query("SELECT id FROM study_plans WHERE user_id=$1", [user]),
    ).toHaveLength(1);
  });
  it("does not create a plan from unfinished, failed or cancelled responses", async () => {
    const b = await api.create(user, set, input());
    await expect(api.save(user, set, b.build.id)).rejects.toMatchObject({
      code: "job_conflict",
    });
    const claim = (await store.claim())!;
    await store.cancel(user, set, b.build.id);
    await store.settle(claim, {
      status: "failed",
      errorCode: "provider_rate_limited",
      result: null,
      usage: UNKNOWN_USAGE,
    });
    await expect(api.save(user, set, b.build.id)).rejects.toMatchObject({
      code: "job_conflict",
    });
    expect(
      await db.query("SELECT id FROM study_plans WHERE user_id=$1", [user]),
    ).toEqual([]);
  });
  it("checks owner, visible set, strict parameters and source versions before quota", async () => {
    for (const body of [
      { ...input(), days: 0 },
      { ...input(), days: 8 },
      { ...input(), dailyMinutes: 10 },
      { ...input(), startDate: "2026-02-30" },
      { ...input(), goal: "bad\u0000" },
      { ...input(), sources: [] },
      { ...input(), sources: [{ materialId: material, version: 2 }] },
    ])
      await expect(api.create(user, set, body)).rejects.toThrow();
    await expect(api.create(bob, set, input())).rejects.toThrow();
    expect((await store.usage(user)).requests).toBe(0);
    const b = await api.create(user, set, input());
    await expect(api.get(bob, set, b.build.id)).rejects.toThrow();
    await expect(api.save(bob, set, b.build.id)).rejects.toThrow();
  });
  it("keeps long original text intact, bounds excerpts and identifies the coverage honestly", async () => {
    const long = text + "一段较长的资料内容。".repeat(6000);
    await updateTextMaterial(db, user, set, material, {
      version: 1,
      body: long,
    });
    const body = {
        ...input(),
        sources: [{ materialId: material, version: 2 }],
      },
      b = await api.create(user, set, body),
      source = b.build.job.inputSnapshot!.sources[0]!;
    expect(Buffer.byteLength(source.body)).toBeLessThanOrEqual(32768);
    expect(source.coverage).toEqual({
      originalCharacters: long.length,
      usedCharacters: source.body.length,
    });
    expect(source.bodySha256).toBe(
      createHash("sha256").update(source.body).digest("hex"),
    );
    expect(
      (
        await db.query<{ body: string }>(
          "SELECT body FROM study_materials WHERE id=$1",
          [material],
        )
      )[0]!.body,
    ).toBe(long);
  });
  it("sends learning objectives and goal to the existing model, without changing its output contract", async () => {
    await api.create(user, set, input());
    const claim = (await store.claim())!;
    let body: any;
    const quote = text.slice(0, 24),
      raw = {
        title: "三天学习安排",
        points: [1, 2, 3].map((n) => ({
          text: "解释水循环的一个过程 " + n,
          citations: [{ sourceId: "s1", quote }],
        })),
      };
    const fake: typeof fetch = async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({
        choices: [
          { message: { content: JSON.stringify(raw) }, finish_reason: "stop" },
        ],
      });
    };
    const model = createOpenRouterGenerationProvider({
      config: provider,
      apiKey: "synthetic-test-only-credential",
      fetch: fake,
    });
    expect(
      (await model.generate(claim, new AbortController().signal)).status,
    ).toBe("succeeded");
    expect(body.messages[0].content).toContain("consecutive days");
    expect(body.messages[0].content).toContain("30 minutes per day");
    expect(body.messages[1].content).toContain("弄懂过程与实际应用");
    expect(body.model).toBe(provider.model);
  });
  it("protects the materialization schema and historical v21 upgrade", async () => {
    const b = await api.create(user, set, input());
    await expect(
      db.query("UPDATE study_slim_plans SET daily_minutes=60 WHERE job_id=$1", [
        b.build.id,
      ]),
    ).rejects.toThrow(/immutable/);
    await checkMigrations(db);
  });
  it("registers authenticated, CSRF-protected APIs and rejects client-authored plans", async () => {
    const csrf = "a".repeat(43),
      headers = {
        cookie: `__Host-planplan-session=${user}`,
        origin: "https://study.clyna.ai",
        "X-PlanPlan-Expected-User": user,
        "X-CSRF-Token": csrf,
        "content-type": "application/json",
      },
      http = createApp(db, {
        releaseId: "slim-test",
        generationStore: store,
        rateLimitSecret: new Uint8Array(32).fill(1),
        sessionFetch: async () =>
          Response.json({ userId: user, csrfToken: csrf }),
      }),
      root = `/v1/study/sets/${set}/slim-plans`;
    expect((await http.request(root)).status).toBe(401);
    expect(
      (
        await http.request(root, {
          method: "POST",
          headers: { ...headers, "X-CSRF-Token": "bad" },
          body: JSON.stringify(input()),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await http.request(root, {
          method: "POST",
          headers,
          body: JSON.stringify({ ...input(), plan: { title: "伪造计划" } }),
        })
      ).status,
    ).toBe(400);
    const response = await http.request(root, {
      method: "POST",
      headers,
      body: JSON.stringify(input()),
    });
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(
      (await http.request(root, { method: "DELETE", headers })).status,
    ).toBe(405);
  });
});
it("upgrades real v21 without modifying its registry or sources", async () => {
  const db = await openTestDb();
  try {
    await dropAdditionsAfter(db, 21);
    const before = await db.query(
      "SELECT * FROM studyc_schema_migrations ORDER BY version",
    );
    await migrate(db);
    await checkMigrations(db);
    expect(
      await db.query(
        "SELECT * FROM studyc_schema_migrations WHERE version<=21 ORDER BY version",
      ),
    ).toEqual(before);
    expect(
      (
        await db.query<{ version: number }>(
          "SELECT version FROM studyc_schema_migrations ORDER BY version DESC LIMIT 1",
        )
      )[0]!.version,
    ).toBe(LEARNING_MIGRATIONS.at(-1)!.version);
  } finally {
    await db.close();
  }
}, 30000);
