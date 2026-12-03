import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import type { Db } from "../src/db/db.js";
import { openTestDb } from "./database.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  NOT_SENT_USAGE,
  type ClaimedGeneration,
} from "../src/generation/types.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import { LettaMappings } from "../src/letta/mappings.js";
import { LettaExecutionStore } from "../src/letta/execution-store.js";
import { ChatService } from "../src/services/chat.js";
import { LearningProfileService } from "../src/services/learning-profile.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { validateGenerationOutput } from "../src/generation/provider.js";
import { createApp } from "../src/api/app.js";
describe("existing chat contract under explicit Letta adoption", () => {
  let db: Db,
    user: string,
    bob: string,
    set: string,
    x: string,
    y: string,
    thread: string,
    store: GenerationStore,
    legacy: GenerationStore,
    chat: ChatService;
  const body = "资料中的城市不透水路面会减少雨水下渗，并增加暴雨时的地表径流。";
  beforeEach(async () => {
    db = await openTestDb();
    const users = (
      await db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id",
      )
    ).map((r) => r.id);
    user=users[0]!;bob=users[1]!;
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "A课程",
      })
    ).studySet.id;
    x = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "X",
        body,
      })
    ).material.id;
    y = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "Y",
        body: "这份资料只讨论植物通过光合作用将光能转化为化学能，不讨论城市。",
      })
    ).material.id;
    const primary = generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" });
    legacy = new GenerationStore(db, DEFAULT_GENERATION_POLICY, primary);
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, primary, {
      chatProviderConfig: lettaProviderConfig(),
    });
    chat = new ChatService(db, store);
    thread = (await chat.create(user, set, { clientRequestId: randomUUID() }))
      .thread.id;
  }, 30000);
  afterEach(async () => db.close());
  const input = (source = x) => ({
    clientRequestId: randomUUID(),
    question: "解释资料里的重点",
    language: "zh-CN" as const,
    sources: [{ materialId: source, version: 1 }],
  });
  const outcome = (claim: ClaimedGeneration) => ({
    status: "succeeded" as const,
    errorCode: null,
    usage: { ...NOT_SENT_USAGE },
    result: validateGenerationOutput(
      JSON.stringify({
        answer: "资料中的重点概念可以从原文理解。",
        citations: [{ sourceId: "s1", quote: claim.snapshot.sources[0]!.body }],
        insufficientEvidence: false,
      }),
      claim.snapshot,
    ),
  });
  async function activate(claim: ClaimedGeneration) {
    const m = new LettaMappings(db),
      r = await m.ensureRuntime(user);
    await m.bindAgent(user, r.id, "agent-fixture");
    const c = await m.ensureConversation(
      user,
      set,
      thread,
      claim.snapshot.sources,
    );
    await m.bindConversation(user, c.id, "conv-" + c.id);
    const s = (await m.intent(claim, c.id)).submission,
      e = new LettaExecutionStore(db);
    await e.catalog(
      await m.runtime(user, r.id),
      randomBytes(32).toString("base64url"),
    );
    await e.activate(claim, s);
    await e.beforeSend(claim, s.id);
    await e.accepted(claim, s.id);
    return { m, r, c, s, e };
  }
  it("uses Letta only for new chat while keeping plan routing direct and old successful UI history readable", async () => {
    const old = new ChatService(db, legacy),
      sent = await old.send(user, set, thread, input()),
      claim = (await legacy.claim())!;
    await legacy.settle(claim, outcome(claim));
    const fresh = await chat.send(user, set, thread, input());
    expect(fresh.job.providerConfig).toMatchObject({
      execution: "letta",
      schemaVersion: 3,
    });
    expect(fresh.job.config).toMatchObject({ history: [] });
    expect(
      (await chat.get(user, set, thread)).turns[0]!.job.result,
    ).not.toBeNull();
    const plan = await store.create(user, set, {
      clientRequestId: randomUUID(),
      kind: "study_outline",
      sources: [{ materialId: x, version: 1 }],
      config: { language: "zh-CN", pointCount: 1 },
    });
    expect(plan.job.providerConfig).toMatchObject({
      execution: "direct",
      schemaVersion: 2,
    });
    expect(sent.job.id).not.toBe(fresh.job.id);
  });
  it("freezes a confirmed profile at enqueue and records clean-start adoption exactly once across reopen/replay", async () => {
    const profiles = new LearningProfileService(db);
    await profiles.edit(user, {
      expectedVersion: 0,
      fields: {
        goal: "理解概念",
        dailyMinutes: 30,
        language: "zh-CN",
        explanationStyle: "examples_first",
      },
    });
    const request = input(),
      first = await chat.send(user, set, thread, request);
    await profiles.edit(user, {
      expectedVersion: 1,
      fields: {
        goal: "新目标",
        dailyMinutes: 60,
        language: "en",
        explanationStyle: "concise",
      },
    });
    expect((await chat.send(user, set, thread, request)).replayed).toBe(true);
    await chat.get(user, set, thread);
    await chat.get(user, set, thread);
    const [context] = await db.query<{
      profile_version: number;
      profile_fields: { dailyMinutes: number };
    }>(
      "SELECT profile_version,profile_fields FROM study_letta_job_contexts WHERE job_id=$1",
      [first.job.id],
    );
    expect(context).toMatchObject({
      profile_version: 1,
      profile_fields: { dailyMinutes: 30 },
    });
    expect(
      await db.query(
        "SELECT migration_version,mode FROM study_letta_chat_adoptions",
      ),
    ).toEqual([{ migration_version: 1, mode: "clean_start" }]);
    await chat.stop(user, set, thread, first.turn.id);
    const retry = await chat.retry(user, set, thread, first.turn.id, {
      clientRequestId: randomUUID(),
    });
    expect(retry.job.attemptCount).toBe(2);
    expect(
      (
        await db.query(
          "SELECT profile_version,profile_fields FROM study_letta_job_contexts WHERE job_id=$1",
          [first.job.id],
        )
      )[0],
    ).toEqual(context);
  });
  it("creates a separate source context for Y and never imports X, failed/cancelled turns, or another course into the frozen input", async () => {
    const first = await chat.send(user, set, thread, input()),
      claim = (await store.claim())!,
      a = await activate(claim),
      result = outcome(claim);
    await a.e.terminal(claim, a.s.id, result);
    await store.settle(claim, result);
    const second = await chat.send(user, set, thread, input(y)),
      next = (await store.claim())!;
    expect(second.job.config).toMatchObject({ history: [] });
    expect(next.snapshot.sources.map((s) => s.materialId)).toEqual([y]);
    const b = await a.m.ensureConversation(
      user,
      set,
      thread,
      next.snapshot.sources,
    );
    expect(b.id).not.toBe(a.c.id);
    expect(b.source_scope_sha256).not.toBe(a.c.source_scope_sha256);
    await expect(chat.get(bob, set, thread)).rejects.toMatchObject({
      code: "not_found",
    });
    const other = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "另一课程",
      })
    ).studySet.id;
    await expect(chat.get(user, other, thread)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(
      (await chat.get(user, set, thread)).turns[0]!.job.result,
    ).not.toBeNull();
    expect(first.job.id).not.toBe(second.job.id);
  });
  it("revokes old-epoch retries atomically without consuming another attempt or profile snapshot", async () => {
    const first = await chat.send(user, set, thread, input());
    await chat.stop(user, set, thread, first.turn.id);
    await db.query(
      "UPDATE study_memory_epochs SET state='revoked' WHERE user_id=$1",
      [user],
    );
    await db.query(
      "INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,2,'active')",
      [user],
    );
    await expect(
      chat.retry(user, set, thread, first.turn.id, {
        clientRequestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "job_conflict" });
    expect((await store.get(user, set, first.job.id)).attemptCount).toBe(1);
    expect(
      (await chat.send(user, set, thread, input())).job.config,
    ).toMatchObject({ history: [] });
    expect(
      await db.query(
        "SELECT epoch FROM study_letta_chat_adoptions ORDER BY epoch",
      ),
    ).toEqual([{ epoch: 1 }, { epoch: 2 }]);
  });
  it("keeps protected SSE open for unconfirmed external work even after a terminal business attempt, and exposes no internal capability", async () => {
    const first = await chat.send(user, set, thread, input()),
      claim = (await store.claim())!,
      a = await activate(claim);
    expect((await store.get(user, set, claim.jobId)).execution?.phase).toBe(
      "answering",
    );
    await chat.stop(user, set, thread, first.turn.id);
    await store.settle(claim, {
      status: "cancelled",
      result: null,
      errorCode: "cancelled",
      usage: { ...NOT_SENT_USAGE },
    });
    await a.e.unresolved(a.s.id);
    const job = await store.get(user, set, claim.jobId);
    expect(job.execution).toEqual({
      phase: "recovering",
      blocksNewWork: true,
      contextMode: "clean_start",
    });
    const wire = JSON.stringify(job);
    for (const secret of [
      a.r.runtime_key,
      a.s.otid,
      a.c.external_conversation_id,
      claim.leaseToken,
      "checkpoint",
      "leaseTokenSha256",
    ])
      if (secret) expect(wire).not.toContain(secret);
    await expect(
      chat.retry(user, set, thread, first.turn.id, {
        clientRequestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "job_conflict" });
    const app = createApp(db, {
      releaseId: "letta-sse",
      rateLimitSecret: randomBytes(48),
      generationStore: store,
      sessionFetch: async () =>
        Response.json({ userId: user, csrfToken: "c".repeat(43) }),
    });
    const response = await app.request(
        `/v1/study/sets/${set}/chat/threads/${thread}/messages/${first.turn.id}/events`,
        {
          headers: {
            cookie: "__Host-planplan-session=" + user,
            "X-PlanPlan-Expected-User": user,
          },
        },
      ),
      reader = response.body!.getReader();
    try {
      const firstWire = new TextDecoder().decode((await reader.read()).value);
      expect(firstWire).toContain("recovering");
      expect(firstWire).not.toContain("event: done");
      const next = reader.read();
      expect(
        await Promise.race([
          next.then(() => "closed"),
          new Promise((r) => setTimeout(() => r("waiting"), 300)),
        ]),
      ).toBe("waiting");
      await a.e.stopped(a.s, true, "letta_reconciled_stopped");
      let rest = new TextDecoder().decode((await next).value);
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        rest += new TextDecoder().decode(part.value);
      }
      expect(rest).toContain('"phase":"stopped"');
      expect(rest).toContain("event: done");
    } finally {
      await reader.cancel();
    }
  });
});
