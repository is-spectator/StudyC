import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { Db } from "../src/db/db.js";
import { openTestDb } from "./database.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  NOT_SENT_USAGE,
} from "../src/generation/types.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { createGenerationRuntime } from "../src/runtime/generation-runtime.js";
import { GenerationCallLedger } from "../src/generation/call-ledger.js";
import { validateGenerationOutput } from "../src/generation/provider.js";
import { slimMetrics, recordSlimEvent } from "../src/services/slim-metrics.js";
import { checkMigrations } from "../src/db/migrations.js";
const config = generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" });
describe("pause/drain compatibility and privacy-minimal metrics", () => {
  let db: Db, user: string, bob: string, set: string, material: string;
  beforeAll(async () => {
    db = await openTestDb();
  }, 30000);
  afterAll(async () => db?.close());
  beforeEach(async () => {
    await db.query(
      "UPDATE study_generation_attempts SET status='cancelled',finished_at=now() WHERE status IN('queued','running')",
    );
    await db.query(
      "UPDATE study_generation_jobs SET status='cancelled',result=NULL WHERE status IN('queued','running')",
    );
    [user, bob] = (
      await db.query<{ id: string }>(
        "INSERT INTO users DEFAULT VALUES RETURNING id",
      )
    )
      .map((r) => r.id)
      .concat(
        (
          await db.query<{ id: string }>(
            "INSERT INTO users DEFAULT VALUES RETURNING id",
          )
        ).map((r) => r.id),
      ) as [string, string];
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "运维验收",
      })
    ).studySet.id;
    material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "资料",
        body: "太阳辐射为蒸发提供能量，降水可以补充地下水并产生地表径流。",
      })
    ).material.id;
  });
  const input = () => ({
    clientRequestId: randomUUID(),
    kind: "study_outline" as const,
    sources: [{ materialId: material, version: 1 }],
    config: { language: "zh-CN" as const, pointCount: 1 },
  });
  it("pauses new work and retry while allowing replay, history, cancellation and draining old queued work", async () => {
    const live = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config),
      raw = input(),
      old = (await live.create(user, set, raw)).job,
      paused = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config, {
        acceptNew: false,
      });
    expect((await paused.create(user, set, raw)).replayed).toBe(true);
    await expect(paused.create(user, set, input())).rejects.toMatchObject({
      code: "service_unavailable",
    });
    const c = (await paused.claim())!;
    expect(c.jobId).toBe(old.id);
    const source = c.snapshot.sources[0]!,
      result = validateGenerationOutput(
        JSON.stringify({
          title: "原文目标",
          points: [
            {
              text: "解释蒸发的能量来源",
              citations: [{ sourceId: source.sourceId, quote: source.body }],
            },
          ],
        }),
        c.snapshot,
      );
    await paused.settle(c, {
      status: "succeeded",
      result,
      errorCode: null,
      usage: { ...NOT_SENT_USAGE },
    });
    expect((await paused.get(user, set, old.id)).status).toBe("succeeded");
    const next = (await live.create(user, set, input())).job;
    await paused.cancel(user, set, next.id);
    await expect(
      paused.retry(user, set, next.id, { clientRequestId: randomUUID() }),
    ).rejects.toMatchObject({ code: "service_unavailable" });
    const frozen = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config, {
      claimPaused: true,
    });
    await live.create(user, set, input());
    expect(await frozen.claim()).toBeNull();
  });
  it("disabling Letta explicitly blocks new chat rather than silently changing execution or reading missing secrets", async () => {
    const p = {
        config,
        generate: async () => ({
          status: "failed" as const,
          result: null,
          errorCode: "should_not_call",
          usage: { ...NOT_SENT_USAGE },
        }),
      },
      runtime = await createGenerationRuntime(
        db,
        p,
        DEFAULT_GENERATION_POLICY,
        new GenerationCallLedger(db),
        {
          STUDYC_LETTA_ENABLED: "false",
          STUDYC_LETTA_MANAGER_SECRETS_FILE: "/missing/private-key",
        },
      );
    await expect(
      runtime.store.create(user, set, {
        ...input(),
        kind: "chat_answer",
        config: { language: "zh-CN", question: "解释蒸发", history: [] },
      }),
    ).rejects.toMatchObject({ code: "service_unavailable" });
    expect(
      await db.query("SELECT id FROM study_ai_calls WHERE user_id=$1", [user]),
    ).toHaveLength(0);
    await runtime.close();
  });
  it("rejects pausing the worker while still accepting new jobs", async () => {
    await expect(
      createGenerationRuntime(
        db,
        null,
        DEFAULT_GENERATION_POLICY,
        new GenerationCallLedger(db),
        { STUDYC_WORKER_PAUSED: "true" },
      ),
    ).rejects.toThrow("pausing new generations");
  });
  it("accepts only idempotent fixed-schema event names and owned sets, without arbitrary payloads or client clocks", async () => {
    const e = {
      operationId: randomUUID(),
      kind: "upload_started",
      studySetId: set,
    };
    await recordSlimEvent(db, user, e);
    await recordSlimEvent(db, user, e);
    expect(
      await db.query("SELECT * FROM study_slim_events WHERE user_id=$1", [
        user,
      ]),
    ).toHaveLength(1);
    await expect(recordSlimEvent(db, bob, e)).rejects.toMatchObject({
      code: "not_found",
    });
    for (const extra of [
      { question: "private" },
      { apiKey: "private" },
      { filename: "private" },
      { createdAt: "1999-01-01" },
    ])
      await expect(
        recordSlimEvent(db, user, { ...e, ...extra }),
      ).rejects.toThrow();
    await expect(
      db.query(
        "UPDATE study_slim_events SET kind='upload_succeeded' WHERE user_id=$1",
        [user],
      ),
    ).rejects.toThrow();
  });
  it("reports reconcilable cohorts and separate unknown reserves with no original text", async () => {
    const id = randomUUID();
    await recordSlimEvent(db, user, {
      operationId: id,
      kind: "upload_started",
      studySetId: set,
    });
    await recordSlimEvent(db, user, {
      operationId: id,
      kind: "upload_unknown",
      studySetId: set,
    });
    await recordSlimEvent(db, user, {
      operationId: id,
      kind: "upload_succeeded",
      studySetId: set,
    });
    await recordSlimEvent(db, user, {
      operationId: randomUUID(),
      kind: "learning_visit",
    });
    const report = await slimMetrics(db, "2026-01-01T00:00:00Z");
    expect(report.uploadSaveSuccess.numerator).toBeGreaterThanOrEqual(1);
    expect(report.planCosts.reservedUnknownCny).toBeGreaterThanOrEqual(0);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("太阳辐射");
    expect(serialized).not.toContain(material);
    expect(serialized).not.toContain(user);
    expect(report.returningLearningUtcDays.numerator).toBe(0);
  });
  it("detects disabled telemetry guards without repairing or rewriting migration fingerprints", async () => {
    await db.exec(
      "ALTER TABLE study_slim_events DISABLE TRIGGER identity_guard",
    );
    await expect(checkMigrations(db)).rejects.toThrow(/drift/);
    await db.exec(
      "ALTER TABLE study_slim_events ENABLE TRIGGER identity_guard",
    );
    await expect(checkMigrations(db)).resolves.toBeUndefined();
  });
});
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "real PostgreSQL simultaneous worker/ledger/lease competition",
  () => {
    it("uses multiple actual backend sessions and grants only one rollout execution lease", async () => {
      const db = await openTestDb();
      try {
        const pids = await Promise.all([
          db.tx(async (q) => {
            const rows = await q.query<{ pid: number }>(
              "SELECT pg_backend_pid() AS pid,pg_sleep(0.1)",
            );
            return rows[0]!.pid;
          }),
          db.tx(async (q) => {
            const rows = await q.query<{ pid: number }>(
              "SELECT pg_backend_pid() AS pid,pg_sleep(0.1)",
            );
            return rows[0]!.pid;
          }),
        ]);
        expect(new Set(pids).size).toBe(2);
        const policy = { ...DEFAULT_GENERATION_POLICY, globalConcurrency: 1 },
          a = new GenerationStore(db, policy, config),
          b = new GenerationStore(db, policy, config);
        for (let i = 0; i < 2; i++) {
          const user = (
              await db.query<{ id: string }>(
                "INSERT INTO users DEFAULT VALUES RETURNING id",
              )
            )[0]!.id,
            set = (
              await createStudySet(db, user, {
                clientRequestId: randomUUID(),
                title: "竞争",
              })
            ).studySet.id,
            material = (
              await createTextMaterial(db, user, set, {
                clientRequestId: randomUUID(),
                title: "资料",
                body: "水蒸气遇冷会凝结，降水补充地表水和地下水。",
              })
            ).material.id;
          await a.create(user, set, {
            clientRequestId: randomUUID(),
            kind: "study_outline",
            sources: [{ materialId: material, version: 1 }],
            config: { language: "zh-CN", pointCount: 1 },
          });
        }
        const claims = await Promise.all([a.claim(), b.claim()]);
        expect(claims.filter(Boolean)).toHaveLength(1);
        const claim = claims.find(Boolean)!;
        await db.query(
          "UPDATE study_generation_attempts SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [claim.attemptId],
        );
        await Promise.all([a.recoverExpired(), b.recoverExpired()]);
        await a.settle(claim, {
          status: "succeeded",
          result: null,
          errorCode: null,
          usage: {
            state: "reported",
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            costCredits: null,
            providerRequestId: null,
          },
        });
        expect(
          (await a.get(claim.userId, claim.studySetId, claim.jobId)).status,
        ).toBe("interrupted");
        const second = await b.claim();
        expect(second).toBeTruthy();
        expect(second!.jobId).not.toBe(claim.jobId);
      } finally {
        await db.close();
      }
    }, 30000);
  },
);
