import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GenerationCallLedger,
  DEFAULT_CALL_BUDGET,
  meterDirectProvider,
  callBudgetFromEnv,
} from "../src/generation/call-ledger.js";
import { GenerationStore } from "../src/generation/store.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import {
  DEFAULT_GENERATION_POLICY,
  UNKNOWN_USAGE,
  NOT_SENT_USAGE,
  type ClaimedGeneration,
  type GenerationProvider,
} from "../src/generation/types.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import type { Db } from "../src/db/db.js";
import { openTestDb, dropAdditionsAfter } from "./database.js";

const config = generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
  sha = (s: string) => createHash("sha256").update(s).digest("hex");
const reported = {
  state: "reported" as const,
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  costCredits: "0.001",
  providerRequestId: "request-fixture",
};
const input = (stageKey = "stage-1") => ({
  stageKey,
  purpose: "answer" as const,
  requestDigest: sha(stageKey),
  inputLimit: 100,
  outputLimit: 50,
});
describe("per-call token and monetary budget ledger", () => {
  let db: Db,
    user: string,
    set: string,
    claim: ClaimedGeneration,
    store: GenerationStore,
    ledger: GenerationCallLedger,
    now: Date;
  beforeEach(async () => {
    db = await openTestDb();
    now = new Date("2026-12-01T12:00:00Z");
    user = (
      await db.query<{ id: string }>(
        "INSERT INTO users DEFAULT VALUES RETURNING id",
      )
    )[0]!.id;
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "账本",
      })
    ).studySet.id;
    const material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "原文",
        body: "城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。",
      })
    ).material;
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config, {
      now: () => now,
    });
    await store.create(user, set, {
      clientRequestId: randomUUID(),
      kind: "study_outline",
      config: { language: "zh-CN", pointCount: 1 },
      sources: [{ materialId: material.id, version: 1 }],
    });
    claim = (await store.claim())!;
    ledger = new GenerationCallLedger(db, DEFAULT_CALL_BUDGET, () => now);
  }, 30000);
  afterEach(async () => db.close());
  it("records three model calls against one business request, with explicit estimated CNY and no invented actual bill", async () => {
    for (let i = 0; i < 3; i++) {
      const { call } = await ledger.reserve(claim, input("round-" + i));
      await ledger.markSending(claim, call.id);
      await ledger.settle(claim, call.id, reported);
    }
    const summary = await ledger.summary(user),
      group = summary.groups[0]!;
    expect(Number(group.modelCalls)).toBe(3);
    expect(Number(group.reportedTokens)).toBe(45);
    expect(Number(group.estimatedCnyMicros)).toBe(180);
    expect(group.currency).toBe("CNY");
    expect(group.reportedCostCredits).toBeNull();
    expect((await store.usage(user)).requests).toBe(1);
  });
  it("deduplicates reservations, rejects changed payloads and fences immutable call metadata", async () => {
    const [a, b] = await Promise.all([
      ledger.reserve(claim, input()),
      ledger.reserve(claim, input()),
    ]);
    expect(a.call.id).toBe(b.call.id);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    await expect(
      ledger.reserve(claim, { ...input(), requestDigest: sha("different") }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(
      db.query("UPDATE study_ai_calls SET stage_key='tampered' WHERE id=$1", [
        a.call.id,
      ]),
    ).rejects.toBeTruthy();
    expect(
      Number(
        (
          await db.query<{ calls: string }>(
            "SELECT calls FROM study_ai_call_budget",
          )
        )[0]!.calls,
      ),
    ).toBe(1);
  });
  it("keeps unknown spending reserved and accepts a late final report exactly once after cancellation", async () => {
    const { call } = await ledger.reserve(claim, input());
    await ledger.markSending(claim, call.id);
    await ledger.settle(claim, call.id, UNKNOWN_USAGE);
    expect(
      Number((await ledger.summary(user)).groups[0]!.unknownReservedTokens),
    ).toBe(150);
    await store.cancel(user, set, claim.jobId);
    await ledger.settle(claim, call.id, reported);
    await ledger.settle(claim, call.id, reported);
    const [budget] = await db.query<{ tokens: string; cny_micros: string }>(
      "SELECT * FROM study_ai_call_budget",
    );
    expect(Number(budget!.tokens)).toBe(15);
    expect(Number(budget!.cny_micros)).toBe(60);
  });
  it("preserves partial usage as unknown and accounts unexpected larger supplier tiers", async () => {
    const { call } = await ledger.reserve(claim, input());
    await ledger.markSending(claim, call.id);
    await ledger.settle(claim, call.id, {
      ...UNKNOWN_USAGE,
      inputTokens: 10,
      providerRequestId: "partial-receipt",
    });
    const [partial] = await db.query(
      "SELECT status,input_tokens,provider_request_id,estimated_cny_micros FROM study_ai_calls WHERE id=$1",
      [call.id],
    );
    expect(partial).toMatchObject({
      status: "unknown",
      provider_request_id: "partial-receipt",
      estimated_cny_micros: null,
    });
    expect(Number(partial!.input_tokens)).toBe(10);
    await ledger.settle(claim, call.id, {
      ...reported,
      inputTokens: 256001,
      outputTokens: 5,
      totalTokens: 256006,
    });
    expect(
      Number((await ledger.summary(user)).groups[0]!.estimatedCnyMicros),
    ).toBe(256001 * 6 + 5 * 24);
  });
  it("releases a proven not-sent reservation but never zeroes an uncertain external send", async () => {
    const first = await ledger.reserve(claim, input());
    await ledger.settle(claim, first.call.id, NOT_SENT_USAGE);
    expect(
      Number(
        (
          await db.query<{ calls: string }>(
            "SELECT calls FROM study_ai_call_budget",
          )
        )[0]!.calls,
      ),
    ).toBe(0);
    const second = await ledger.reserve(claim, input("second"));
    await ledger.markSending(claim, second.call.id);
    await expect(
      ledger.settle(claim, second.call.id, NOT_SENT_USAGE),
    ).rejects.toMatchObject({ code: "job_conflict" });
  });
  it("stops model requests before external dispatch when any budget is exhausted", async () => {
    const tight = new GenerationCallLedger(
      db,
      { ...DEFAULT_CALL_BUDGET, userCalls: 1, globalCalls: 1 },
      () => now,
    );
    const a = await tight.reserve(claim, input());
    await tight.markSending(claim, a.call.id);
    await tight.settle(claim, a.call.id, reported);
    await expect(tight.reserve(claim, input("second"))).rejects.toMatchObject({
      code: "quota_exceeded",
    });
    const generate = vi.fn<GenerationProvider["generate"]>(async () => ({
      status: "failed",
      result: null,
      errorCode: "fixture",
      usage: reported,
    }));
    const metered = meterDirectProvider({ config, generate }, tight);
    expect(
      await metered.generate(claim, new AbortController().signal),
    ).toMatchObject({
      errorCode: "quota_exceeded",
      usage: { state: "not_sent" },
    });
    expect(generate).not.toHaveBeenCalled();
  });
  it("enforces monetary and token reservations across competing service instances", async () => {
    const policy = {
      ...DEFAULT_CALL_BUDGET,
      userCnyMicros: 700,
      globalCnyMicros: 700,
    };
    const a = new GenerationCallLedger(db, policy, () => now),
      b = new GenerationCallLedger(db, policy, () => now);
    const results = await Promise.allSettled([
      a.reserve(claim, input("a")),
      b.reserve(claim, input("b")),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((x) => x.status === "rejected")).toHaveLength(1);
    const tokens = new GenerationCallLedger(
      db,
      { ...DEFAULT_CALL_BUDGET, userTokens: 160, globalTokens: 160 },
      () => now,
    );
    await expect(tokens.reserve(claim, input("c"))).rejects.toMatchObject({
      code: "quota_exceeded",
    });
  });
  it("settles against the original UTC budget day and retains global reservations after account deletion", async () => {
    const { call } = await ledger.reserve(claim, input());
    await ledger.markSending(claim, call.id);
    now = new Date("2026-12-02T00:00:00Z");
    await ledger.settle(claim, call.id, reported);
    expect((await ledger.summary(user)).groups).toHaveLength(0);
    expect(
      Number(
        (
          await db.query<{ cny_micros: string }>(
            "SELECT cny_micros FROM study_ai_call_budget WHERE day='2026-12-01'",
          )
        )[0]!.cny_micros,
      ),
    ).toBe(60);
    await db.query("DELETE FROM users WHERE id=$1", [user]);
    expect(await db.query("SELECT id FROM study_ai_calls")).toHaveLength(0);
    expect(
      Number(
        (
          await db.query<{ cny_micros: string }>(
            "SELECT cny_micros FROM study_ai_call_budget",
          )
        )[0]!.cny_micros,
      ),
    ).toBe(60);
  });
  it("rejects stale lease callbacks, forged ownership and unsupported price tiers", async () => {
    await expect(
      ledger.reserve({ ...claim, userId: randomUUID() }, input()),
    ).rejects.toBeTruthy();
    await expect(
      ledger.reserve(
        { ...claim, providerConfig: generationProviderConfig({}) },
        input(),
      ),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await expect(
      ledger.reserve(claim, { ...input(), inputLimit: 256001 }),
    ).rejects.toMatchObject({ code: "quota_exceeded" });
    now = new Date(Date.parse(claim.leaseExpiresAt) + 1);
    await expect(ledger.reserve(claim, input())).rejects.toMatchObject({
      code: "job_conflict",
    });
  });
  it("keeps OpenRouter credits separate from CNY estimates", async () => {
    await store.cancel(user, set, claim.jobId);
    await store.settle(claim, {
      status: "cancelled",
      result: null,
      errorCode: "cancelled",
      usage: NOT_SENT_USAGE,
    });
    const old = generationProviderConfig({}),
      oldStore = new GenerationStore(db, DEFAULT_GENERATION_POLICY, old, {
        now: () => now,
      });
    const source = claim.snapshot.sources[0]!;
    await oldStore.create(user, set, {
      clientRequestId: randomUUID(),
      kind: "study_outline",
      config: { language: "zh-CN", pointCount: 1 },
      sources: [{ materialId: source.materialId, version: source.version }],
    });
    const oldClaim = (await oldStore.claim())!;
    const { call } = await ledger.reserve(oldClaim, input());
    await ledger.markSending(oldClaim, call.id);
    await ledger.settle(oldClaim, call.id, reported);
    const group = (await ledger.summary(user)).groups[0]!;
    expect(group.currency).toBeNull();
    expect(group.estimatedCnyMicros).toBeNull();
    expect(Number(group.reportedCostCredits)).toBe(0.001);
  });
  it("upgrades a genuine v22 database without changing its registered history", async () => {
    await dropAdditionsAfter(db, 22);
    const before = await db.query(
      "SELECT version,checksum,schema_fingerprint FROM studyc_schema_migrations ORDER BY version",
    );
    await migrate(db);
    await checkMigrations(db);
    await migrate(db);
    expect(
      await db.query(
        "SELECT version,checksum,schema_fingerprint FROM studyc_schema_migrations WHERE version<=22 ORDER BY version",
      ),
    ).toEqual(before);
    await db.exec(
      "ALTER TABLE study_ai_calls DROP CONSTRAINT study_ai_calls_request_sha256_check",
    );
    await expect(checkMigrations(db)).rejects.toThrow("drift");
  });
});

it("validates explicit call budgets without changing the old business request defaults", () => {
  expect(callBudgetFromEnv({})).toEqual(DEFAULT_CALL_BUDGET);
  expect(
    callBudgetFromEnv({ STUDYC_AI_USER_DAILY_CNY_MICROS: "500000" })
      .userCnyMicros,
  ).toBe(500000);
  expect(() =>
    callBudgetFromEnv({ STUDYC_AI_USER_DAILY_MODEL_CALLS: "0" }),
  ).toThrow();
  expect(() =>
    callBudgetFromEnv({ STUDYC_AI_USER_DAILY_MODEL_CALLS: "1000" }),
  ).toThrow();
});
