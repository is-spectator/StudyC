import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { lettaFixture } from "./letta-fixture.js";
import { LettaExecutionStore } from "../src/letta/execution-store.js";
import { LettaToolGateway } from "../src/letta/tools.js";
import { GenerationStore } from "../src/generation/store.js";
import { DEFAULT_GENERATION_POLICY } from "../src/generation/types.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import {
  sameProviderConfig,
  validateProviderConfig,
  validateGenerationOutput,
  createBailianGenerationProvider,
} from "../src/generation/provider.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import {
  NOT_SENT_USAGE,
  type GenerationOutcome,
} from "../src/generation/types.js";
import { ChatService } from "../src/services/chat.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
describe("durable Letta execution state, routing and lease fences", () => {
  let f: Awaited<ReturnType<typeof lettaFixture>>;
  beforeEach(async () => {
    f = await lettaFixture();
  }, 30000);
  afterEach(async () => f.db.close());
  const result = (): GenerationOutcome => ({
    status: "succeeded",
    errorCode: null,
    usage: { ...NOT_SENT_USAGE },
    result: validateGenerationOutput(
      JSON.stringify({
        answer: "不透水路面增加径流。",
        citations: [{ sourceId: "s1", quote: f.body }],
        insufficientEvidence: false,
      }),
      f.claim.snapshot,
    ),
  });
  it("keeps historical direct configuration distinct and refuses to run the Letta identity in a one-shot adapter", () => {
    const direct = generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
      letta = lettaProviderConfig();
    expect(sameProviderConfig(direct, letta)).toBe(false);
    expect(sameProviderConfig(letta, { ...letta })).toBe(true);
    for (const forged of [
      { ...letta, maxModelCalls: 7 },
      { ...letta, sdkVersion: "latest" },
      { ...letta, timeoutMs: 91000 },
      { ...letta, enableThinking: true },
    ])
      expect(() => validateProviderConfig(forged as any)).toThrow();
    expect(() =>
      createBailianGenerationProvider({
        config: letta,
        apiKey: "synthetic-test-key-only",
      }),
    ).toThrow("Direct Bailian");
  });
  it("records intent before transport, only acknowledges positive evidence, and never re-enqueues a replay", async () => {
    const [before] = await f.db.query<{
      status: string;
      submitted_at: Date | null;
      checkpoint: any;
    }>(
      "SELECT status,submitted_at,checkpoint FROM study_letta_submissions WHERE id=$1",
      [f.submission.id],
    );
    expect(before!.status).toBe("intent");
    expect(before!.submitted_at).not.toBeNull();
    expect(before!.checkpoint.phase).toBe("sending");
    const replay = await f.mapping.intent(f.claim, f.context.id);
    expect(replay.replayed).toBe(true);
    expect(replay.submission.otid).toBe(f.submission.otid);
    await f.execution.accepted(f.claim, f.submission.id);
    expect(
      (
        await f.db.query<{ status: string }>(
          "SELECT status FROM study_letta_submissions",
        )
      )[0]!.status,
    ).toBe("accepted");
    await f.execution.claimForToken(f.token);
    expect(
      (
        await f.db.query<{ status: string }>(
          "SELECT status FROM study_letta_submissions",
        )
      )[0]!.status,
    ).toBe("accepted");
    const saved = await f.db.query<{ token_sha256: string }>(
      "SELECT token_sha256 FROM study_letta_gateway_grants",
    );
    expect(saved[0]!.token_sha256).not.toBe(f.token);
    expect(JSON.stringify(saved)).not.toContain(f.token);
  });
  it("does not release the rollout slot merely because the database attempt was cancelled or its lease expired", async () => {
    await f.store.cancel(f.user, f.set, f.claim.jobId);
    await f.store.settle(f.claim, {
      status: "cancelled",
      result: null,
      errorCode: "cancelled",
      usage: { ...NOT_SENT_USAGE },
    });
    await f.execution.unresolved(f.submission.id);
    const bob = (
      await f.db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT) RETURNING id",
      )
    )[0]!.id;
    const set = (
      await createStudySet(f.db, bob, {
        clientRequestId: randomUUID(),
        title: "B",
      })
    ).studySet.id;
    const source = (
      await createTextMaterial(f.db, bob, set, {
        clientRequestId: randomUUID(),
        title: "B原文",
        body: f.body,
      })
    ).material.id;
    const chat = new ChatService(f.db, f.store),
      thread = (await chat.create(bob, set, { clientRequestId: randomUUID() }))
        .thread.id;
    await chat.send(bob, set, thread, {
      clientRequestId: randomUUID(),
      question: "水循环",
      language: "zh-CN",
      sources: [{ materialId: source, version: 1 }],
    });
    expect(await f.store.claim()).toBeNull();
    await f.execution.stopped(f.submission, false, "letta_stop_unconfirmed");
    expect(await f.store.claim()).toBeNull();
    await f.execution.stopped(f.submission, true, "letta_reconciled_stopped");
    expect((await f.store.claim())?.userId).toBe(bob);
    expect(await f.execution.catalogAllowed(f.token)).toBe(false);
  });
  it("persists one validated terminal candidate before the independent business commit, with epoch and lease fencing at both commits", async () => {
    await f.execution.claimForToken(f.token);
    const outcome = result();
    await f.execution.terminal(f.claim, f.submission.id, outcome);
    const [checkpoint] = await f.db.query<{
      checkpoint: { outcome: GenerationOutcome };
    }>("SELECT checkpoint FROM study_letta_submissions");
    expect(checkpoint!.checkpoint.outcome).toEqual(outcome);
    expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).toBe(
      "running",
    );
    await f.store.settle(f.claim, outcome);
    await f.store.settle(f.claim, outcome);
    expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).toBe(
      "succeeded",
    );
    expect(await f.execution.catalogAllowed(f.token)).toBe(false);
    await expect(
      f.execution.terminal(f.claim, f.submission.id, outcome),
    ).rejects.toBeDefined();
  });
  it.each(["epoch", "lease", "unpersisted_result"])(
    "rejects a terminal business result after %s changes",
    async (reason) => {
      await f.execution.claimForToken(f.token);
      const outcome = result();
      if (reason !== "unpersisted_result")
        await f.execution.terminal(f.claim, f.submission.id, outcome);
      if (reason === "epoch")
        await f.db.query(
          "UPDATE study_memory_epochs SET state='revoked' WHERE user_id=$1",
          [f.user],
        );
      if (reason === "lease")
        await f.db.query(
          "UPDATE study_generation_attempts SET lease_token=$2 WHERE id=$1",
          [f.claim.attemptId, randomUUID()],
        );
      await f.store.settle(f.claim, outcome);
      expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).not.toBe(
        "succeeded",
      );
    },
  );
  it("finds stale external intents after lease expiry without treating missing run IDs or messages as not-sent evidence", async () => {
    await f.db.query(
      "UPDATE study_generation_attempts SET lease_expires_at=$2 WHERE id=$1",
      [f.claim.attemptId, new Date(0)],
    );
    expect((await f.execution.stale()).map((s) => s.id)).toEqual([
      f.submission.id,
    ]);
    await f.store.recoverExpired();
    expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).toBe(
      "interrupted",
    );
    expect((await f.execution.stale())[0]!.run_ids).toEqual([]);
    await expect(f.execution.claimForToken(f.token)).rejects.toBeDefined();
    expect((await f.execution.stale())[0]!.id).toBe(f.submission.id);
  });
  it("renews a live short lease within the original 90-second deadline, and never renews another owner or an expired lease", async () => {
    expect(await f.store.renewLettaLease(f.claim)).toBe(true);
    const [a] = await f.db.query<{ started_at: Date; lease_expires_at: Date }>(
      "SELECT started_at,lease_expires_at FROM study_generation_attempts WHERE id=$1",
      [f.claim.attemptId],
    );
    expect(a!.lease_expires_at.getTime() - Date.now()).toBeLessThanOrEqual(
      15000,
    );
    expect(
      a!.lease_expires_at.getTime() - a!.started_at.getTime(),
    ).toBeLessThanOrEqual(90000);
    expect(
      await f.store.renewLettaLease({ ...f.claim, leaseToken: randomUUID() }),
    ).toBe(false);
    await f.db.query(
      "UPDATE study_generation_attempts SET lease_expires_at=$2 WHERE id=$1",
      [f.claim.attemptId, new Date(0)],
    );
    expect(await f.store.renewLettaLease(f.claim)).toBe(false);
  });
  it("uses database time so a stale controller clock cannot revive expired tools, sending, heartbeats or business results", async () => {
    const oldClock = () => new Date(0),
      oldStore = new GenerationStore(
        f.db,
        DEFAULT_GENERATION_POLICY,
        f.config,
        { now: oldClock },
      );
    await f.db.query(
      "UPDATE study_generation_attempts SET lease_expires_at=$2 WHERE id=$1",
      [f.claim.attemptId, new Date(Date.now() - 1000)],
    );
    expect(
      await new LettaToolGateway(
        f.db,
        f.claim,
        f.submission.id,
        oldClock,
        true,
      ).invoke("call_stale", "study_profile", {}),
    ).toMatchObject({ ok: false, error: { code: "tool_context_revoked" } });
    await expect(
      new LettaExecutionStore(f.db, oldClock).claimForToken(f.token),
    ).rejects.toBeDefined();
    expect(await oldStore.renewLettaLease(f.claim)).toBe(false);
    await f.db.query(
      "UPDATE study_generation_attempts SET lease_expires_at=$2 WHERE id=$1",
      [f.claim.attemptId, new Date(Date.now() + 15000)],
    );
    await f.execution.claimForToken(f.token);
    const outcome = result();
    await f.execution.terminal(f.claim, f.submission.id, outcome);
    await f.db.query(
      "UPDATE study_generation_attempts SET lease_expires_at=$2 WHERE id=$1",
      [f.claim.attemptId, new Date(Date.now() - 1000)],
    );
    await oldStore.settle(f.claim, outcome);
    expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).toBe(
      "interrupted",
    );
  });
});
