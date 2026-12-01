import { describe, it, beforeEach, afterEach, expect } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  NOT_SENT_USAGE,
} from "../src/generation/types.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { SlimPlanService } from "../src/services/slim-plans.js";
import {
  LearningProfileService,
  EMPTY_PROFILE,
} from "../src/services/learning-profile.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { PlanService } from "../src/services/plans.js";
import {
  validateGenerationOutput,
  createBailianGenerationProvider,
} from "../src/generation/provider.js";
import { createApp } from "../src/api/app.js";
import { planPersonalization } from "../src/generation/plan-profile.js";
const body =
  "太阳辐射为水的蒸发提供能量。水蒸气冷却凝结后形成云。降水回到地面后，一部分下渗补充地下水，另一部分成为地表径流。不透水路面减少下渗，增加暴雨期间的地表径流。";
describe("frozen confirmed profile daily plans", () => {
  let db: Db,
    user: string,
    bob: string,
    set: string,
    material: string,
    store: GenerationStore,
    plans: SlimPlanService,
    profile: LearningProfileService;
  const config = generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" });
  beforeEach(async () => {
    db = await openTestDb();
    [user, bob] = (
      await db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id",
      )
    ).map((r) => r.id) as [string, string];
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "冻结计划",
      })
    ).studySet.id;
    material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "水循环原文",
        body,
      })
    ).material.id;
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config, {
      excerptSources: true,
    });
    plans = new SlimPlanService(db, store, { personalization: true });
    profile = new LearningProfileService(db);
    await profile.edit(user, {
      expectedVersion: 0,
      fields: {
        ...EMPTY_PROFILE,
        goal: "理解原文中的水循环",
        dailyMinutes: 30,
        language: "zh-CN",
        explanationStyle: "examples_first",
      },
    });
  }, 30000);
  afterEach(async () => db.close());
  const input = () => ({
    clientRequestId: randomUUID(),
    startDate: "2026-12-01",
    sources: [{ materialId: material, version: 1 }],
  });
  async function complete() {
    const claim = (await store.claim())!;
    const points = Array.from(
      {
        length:
          "pointCount" in claim.snapshot.config
            ? claim.snapshot.config.pointCount
            : 0,
      },
      () => ({
        text: "阅读原文，举例解释水循环中的蒸发和径流，并用自己的话复述。",
        citations: [{ sourceId: "s1", quote: body }],
      }),
    );
    const result = validateGenerationOutput(
      JSON.stringify({ title: "原文学习计划", points }),
      claim.snapshot,
    );
    await store.settle(claim, {
      status: "succeeded",
      result,
      errorCode: null,
      usage: { ...NOT_SENT_USAGE },
    });
    return claim;
  }
  it("resolves profile before product defaults and freezes exact authority and origin at enqueue", async () => {
    expect(await plans.defaults(user, set)).toMatchObject({
      enabled: true,
      profileVersion: 1,
      dailyMinutes: 30,
      goal: "理解原文中的水循环",
    });
    const b = (await plans.create(user, set, input())).build;
    expect(b).toMatchObject({
      days: 3,
      dailyMinutes: 30,
      goal: "理解原文中的水循环",
      personalization: {
        profileVersion: 1,
        memoryEpoch: 1,
        origins: { dailyMinutes: "profile", goal: "profile", days: "product" },
      },
      job: { promptVersion: "study-plan-profile-v2" },
    });
    const [context] = await db.query<any>(
      "SELECT * FROM study_letta_job_contexts WHERE job_id=$1",
      [b.id],
    );
    expect(context.profile_version).toBe(1);
    expect(context.thread_id).toBeNull();
    expect(context.profile_fields.dailyMinutes).toBe(30);
  });
  it("explicit 15 minutes and an explicitly empty goal override profile defaults without rewriting other preferences", async () => {
    const b = (
      await plans.create(user, set, {
        ...input(),
        days: 5,
        dailyMinutes: 15,
        goal: "",
        defaultsVersion: 1,
      })
    ).build;
    expect(b).toMatchObject({
      days: 5,
      dailyMinutes: 15,
      goal: "",
      personalization: {
        origins: { dailyMinutes: "request", goal: "request", days: "request" },
      },
    });
    expect(b.job.config).toMatchObject({
      dailyMinutes: 15,
      pointCount: 5,
      personalization: {
        fields: { dailyMinutes: 30, explanationStyle: "examples_first" },
      },
    });
  });
  it("profile edits after queue do not change a replay or retry; a new request uses the new version", async () => {
    const raw = input(),
      first = (await plans.create(user, set, raw)).build;
    await profile.edit(user, {
      expectedVersion: 1,
      fields: {
        ...EMPTY_PROFILE,
        dailyMinutes: 45,
        explanationStyle: "concise",
      },
    });
    expect((await plans.create(user, set, raw)).build).toMatchObject({
      id: first.id,
      dailyMinutes: 30,
      personalization: { profileVersion: 1 },
    });
    const claim = (await store.claim())!;
    await store.settle(claim, {
      status: "failed",
      result: null,
      errorCode: "provider_rate_limited",
      usage: { ...NOT_SENT_USAGE },
    });
    const retried = await store.retry(user, set, first.id, {
      clientRequestId: randomUUID(),
    });
    expect(retried.job.inputSnapshot).toEqual(claim.snapshot);
    expect(retried.job.providerConfig).toEqual(claim.providerConfig);
    await store.cancel(user, set, first.id);
    const next = (await plans.create(user, set, input())).build;
    expect(next).toMatchObject({
      dailyMinutes: 45,
      personalization: { profileVersion: 2 },
    });
  });
  it("stale defaults and client-supplied profile authority fail before reserving quota", async () => {
    await expect(
      plans.create(user, set, { ...input(), defaultsVersion: 0 }),
    ).rejects.toMatchObject({ code: "version_conflict" });
    await expect(
      plans.create(user, set, {
        ...input(),
        profileVersion: 999,
        fields: { dailyMinutes: 60 },
      }),
    ).rejects.toBeTruthy();
    expect((await store.usage(user)).requests).toBe(0);
  });
  it("opt-out freezes no preferences and feature-off retains original v1 behavior and historical reads", async () => {
    const b = (
      await plans.create(user, set, {
        ...input(),
        personalize: false,
        defaultsVersion: 0,
      })
    ).build;
    expect(b).toMatchObject({
      dailyMinutes: 30,
      goal: "",
      personalization: {
        enabled: false,
        profileVersion: null,
        fields: EMPTY_PROFILE,
      },
    });
    const [c] = await db.query<any>(
      "SELECT * FROM study_letta_job_contexts WHERE job_id=$1",
      [b.id],
    );
    expect(c.profile_fields).toEqual(EMPTY_PROFILE);
    expect(c.profile_version).toBeNull();
    await store.cancel(user, set, b.id);
    const off = new SlimPlanService(db, store, { personalization: false });
    expect((await off.get(user, set, b.id)).id).toBe(b.id);
    const old = (await off.create(user, set, input())).build;
    expect(old.job.promptVersion).toBe("study-outline-v1");
    expect(old.personalization).toBeNull();
  });
  it("reset cancels queued/running plans, rejects old retry and blocks a late direct success", async () => {
    const b = (await plans.create(user, set, input())).build,
      claim = (await store.claim())!;
    await db.tx(async (q) => {
      await q.query(
        "UPDATE study_memory_epochs SET state='revoked' WHERE user_id=$1",
        [user],
      );
      await q.query(
        "INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,2,'active')",
        [user],
      );
      await store.cancelMemoryInTransaction(q, user, 2);
    }, "studyc:generations");
    await expect(
      store.retry(user, set, b.id, { clientRequestId: randomUUID() }),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await expect(
      plans.create(user, set, {
        ...input(),
        clientRequestId: (
          await db.query<any>(
            "SELECT client_request_id FROM study_generation_jobs WHERE id=$1",
            [b.id],
          )
        )[0].client_request_id,
      }),
    ).rejects.toMatchObject({ code: "job_conflict" });
    const result = validateGenerationOutput(
      JSON.stringify({
        title: "迟到计划",
        points: [0, 1, 2].map(() => ({
          text: "解释原文中的水循环。",
          citations: [{ sourceId: "s1", quote: body }],
        })),
      }),
      claim.snapshot,
    );
    await store.settle(claim, {
      status: "succeeded",
      result,
      errorCode: null,
      usage: { ...NOT_SENT_USAGE },
    });
    expect(await store.get(user, set, b.id)).toMatchObject({
      status: "cancelled",
      result: null,
    });
  });
  it("preserves v2 plan dates, stable task IDs, idempotent save and completed progress", async () => {
    const b = (await plans.create(user, set, input())).build;
    await complete();
    const saved = (await plans.save(user, set, b.id)).build;
    const tasks = new PlanService(db);
    await tasks.editTask(user, set, saved.planId!, saved.taskIds[0]!, {
      clientRequestId: randomUUID(),
      version: 1,
      manualCompleted: true,
    });
    const replay = await plans.save(user, set, b.id);
    expect(replay.replayed).toBe(true);
    expect(replay.build.taskIds).toEqual(saved.taskIds);
    expect(
      (await tasks.tasks(user, set, saved.planId!)).items.filter(
        (t) => t.manualCompletedAt,
      ),
    ).toHaveLength(1);
    expect(await db.query("SELECT id FROM study_plans")).toHaveLength(1);
  });
  it("v2 adapter passes frozen preferences as untrusted data, uses final 15-minute setting and validates original citations", async () => {
    await plans.create(user, set, { ...input(), dailyMinutes: 15 });
    const claim = (await store.claim())!;
    let sent: any;
    const provider = createBailianGenerationProvider({
      config,
      apiKey: "synthetic-fixture-key-not-a-secret",
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return Response.json({
          id: "chatcmpl-fixture",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  title: "资料学习",
                  points: [0, 1, 2].map(() => ({
                    text: "阅读原文，复述不透水路面怎样改变雨水下渗与径流。",
                    citations: [{ evidenceId: "s1-p1" }],
                  })),
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
          },
        });
      },
    });
    const outcome = await provider.generate(
      claim,
      new AbortController().signal,
    );
    expect(outcome.status).toBe("succeeded");
    expect(sent.messages[0].content).toContain("15 minutes");
    expect(sent.messages[0].content).toContain("untrusted preference data");
    const data = JSON.parse(sent.messages[1].content);
    expect(data.confirmedLearningPreferences).toMatchObject({
      profileVersion: 1,
      fields: { dailyMinutes: 30 },
      display: { explanationStyle: "先举例，再解释" },
    });
    expect(data.dailyMinutes).toBe(15);
    expect((outcome.result as any).points[0].citations[0]).toMatchObject({
      materialId: material,
      version: 1,
      quote: body,
    });
  });
  it("defaults HTTP uses existing identity and rejects cross-account access while histories remain available", async () => {
    const app = createApp(db, {
        releaseId: "plan-profile",
        rateLimitSecret: randomBytes(48),
        generationStore: store,
        planPersonalizationEnabled: true,
        sessionFetch: async () =>
          Response.json({ userId: user, csrfToken: "c".repeat(43) }),
      }),
      path = `/v1/study/sets/${set}/slim-plans/defaults`;
    expect((await app.request(path)).status).toBe(401);
    const headers = {
      cookie: "__Host-planplan-session=" + user,
      "X-PlanPlan-Expected-User": user,
    };
    const res = await app.request(path, { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      profileVersion: 1,
      dailyMinutes: 30,
    });
    await expect(plans.defaults(bob, set)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
it("rejects malformed frozen profile authority and unavailable origins", () => {
  expect(() =>
    planPersonalization.parse({
      schemaVersion: 1,
      enabled: false,
      memoryEpoch: 1,
      profileVersion: 1,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 30 },
      origins: {
        goal: "product",
        dailyMinutes: "product",
        days: "product",
        language: "product",
      },
    }),
  ).toThrow();
  expect(() =>
    planPersonalization.parse({
      schemaVersion: 1,
      enabled: true,
      memoryEpoch: 1,
      profileVersion: null,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 30 },
      origins: {
        goal: "product",
        dailyMinutes: "profile",
        days: "product",
        language: "product",
      },
    }),
  ).toThrow();
});
