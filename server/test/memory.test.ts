import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lettaFixture } from "./letta-fixture.js";
import { MemoryController } from "../src/letta/memory.js";
import {
  FileResetJournal,
  type ResetRecord,
} from "../src/letta/reset-journal.js";
import {
  LearningProfileService,
  EMPTY_PROFILE,
  profileDisplay,
} from "../src/services/learning-profile.js";
import {
  stageCommittedPreferences,
  explicitPreferenceCandidates,
  profileProjection,
} from "../src/letta/memory-records.js";
import { validateGenerationOutput } from "../src/generation/provider.js";
import { NOT_SENT_USAGE } from "../src/generation/types.js";
import { ChatService } from "../src/services/chat.js";
import { createApp } from "../src/api/app.js";
describe("controlled memory commit, synchronization and reset fences", () => {
  let f: Awaited<ReturnType<typeof lettaFixture>>,
    dir: string,
    controller: MemoryController,
    profiles: LearningProfileService;
  let offline = false,
    projectFail = false,
    projects: any[],
    retired: Set<string>;
  const native = new Map<string, any>();
  beforeEach(async () => {
    f = await lettaFixture({
      question: "我每天学习30分钟，我喜欢先举例。城市路面对径流有什么影响？",
    });
    dir = await mkdtemp(join(tmpdir(), "studyc-memory-"));
    projects = [];
    retired = new Set();
    offline = false;
    projectFail = false;
    native.clear();
    const manager = {
      prepare: async (r: any) => {
        if (offline || retired.has(r.id)) throw Error("unavailable");
        return {
          runtimeId: r.id,
          epoch: r.epoch,
          status: "prepared" as const,
          inferenceToken: randomBytes(32).toString("base64url"),
        };
      },
      ensure: async (r: any) => {
        if (offline) throw Error();
        return {
          runtimeId: r.id,
          epoch: r.epoch,
          url: "ws://127.0.0.1:18999/ws",
          authToken: "a".repeat(43),
          status: "ready" as const,
        };
      },
      stop: async (r: any) => {
        if (offline) throw Error();
        return { runtimeId: r.id, status: "stopped" };
      },
      retire: async (r: any) => {
        if (offline) throw Error();
        retired.add(r.id);
        return { runtimeId: r.id, status: "stopped" };
      },
      project: async (r: any, p: any) => {
        if (projectFail || offline || retired.has(r.id)) throw Error();
        const x = profileProjection(p.epoch, p.profileVersion, p.fields),
          old = native.get(r.id);
        if (old && old.payload.profileVersion > p.profileVersion)
          throw Error("stale");
        native.set(r.id, x);
        projects.push(x);
        return {
          runtimeId: r.id,
          epoch: r.epoch,
          status: "projected",
          profileVersion: p.profileVersion,
          sha256: x.sha256,
        };
      },
    };
    const agents = new Map<string, any>();
    const client = () =>
      ({
        agents: {
          list: async ({ name }: any) =>
            [...agents.values()].filter((a) => a.name === name),
          retrieve: async (id: string) => agents.get(id),
        },
        createAgent: async (o: any) => {
          const id = "agent-local-" + randomUUID();
          agents.set(id, { id, ...o });
          return id;
        },
        close: async () => {},
      }) as any;
    controller = new MemoryController(
      f.db,
      f.store,
      manager,
      new FileResetJournal(dir),
      client,
    );
    profiles = new LearningProfileService(f.db);
  }, 30000);
  afterEach(async () => {
    await controller?.close();
    await f?.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function success(
    question = "我每天学习30分钟，我喜欢先举例。城市路面对径流有什么影响？",
  ) {
    const outcome = {
      status: "succeeded" as const,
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
    };
    await f.execution.accepted(f.claim, f.submission.id);
    await f.execution.terminal(f.claim, f.submission.id, outcome, []);
    await f.store.settle(f.claim, outcome);
  }
  it("only committed valid results stage literal preferences, and confirmation is explicit and idempotent", async () => {
    await f.db.tx(
      (q) =>
        stageCommittedPreferences(q, f.user, f.claim.jobId, f.claim.attemptId),
      "studyc:generations",
    );
    expect((await controller.status(f.user)).candidates).toEqual([]);
    await success();
    let status = await controller.status(f.user);
    expect(status.candidates).toHaveLength(2);
    expect((await profiles.get(f.user)).fields).toEqual(EMPTY_PROFILE);
    const c = status.candidates.find((c) => c.field === "dailyMinutes")!;
    await controller.decide(f.user, c.id, {
      decision: "confirm",
      expectedVersion: 0,
    });
    expect((await profiles.get(f.user)).fields.dailyMinutes).toBe(30);
    expect(
      await controller.decide(f.user, c.id, {
        decision: "confirm",
        expectedVersion: 0,
      }),
    ).toEqual({ replayed: true });
    expect((await profiles.get(f.user)).version).toBe(1);
    expect(await f.db.query("SELECT id FROM study_memory_outbox")).toHaveLength(
      1,
    );
    await controller.tick();
    expect((await controller.status(f.user)).sync).toBe("synced");
    expect(projects).toHaveLength(1);
  });
  it("inferred values never auto-overwrite confirmed preferences; cross-user candidate IDs are rejected", async () => {
    await success("普通资料问题");
    await profiles.edit(f.user, {
      expectedVersion: 0,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 60, language: "zh-CN" },
    });
    const [c] = await f.db.query<{ id: string }>(
      "INSERT INTO study_memory_candidates(user_id,epoch,job_id,attempt_id,field_key,value,provenance) VALUES($1,1,$2,$3,'language','\"en\"','inferred') RETURNING id",
      [f.user, f.claim.jobId, f.claim.attemptId],
    );
    expect((await profiles.get(f.user)).fields.dailyMinutes).toBe(60);
    const other = (
      await f.db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT) RETURNING id",
      )
    )[0]!.id;
    await expect(
      controller.decide(other, c!.id, {
        decision: "confirm",
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      controller.decide(f.user, c!.id, {
        decision: "confirm",
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({ code: "version_conflict" });
    await controller.decide(f.user, c!.id, {
      decision: "reject",
      expectedVersion: 1,
    });
    expect((await profiles.get(f.user)).fields.dailyMinutes).toBe(60);
  });
  it("failure/cancellation and a rolled-back business transaction cannot create confirmed facts", async () => {
    await f.store.cancel(f.user, f.set, f.claim.jobId);
    await f.store.settle(f.claim, {
      status: "cancelled",
      result: null,
      errorCode: "cancelled",
      usage: { ...NOT_SENT_USAGE },
    });
    await f.db.tx((q) =>
      stageCommittedPreferences(q, f.user, f.claim.jobId, f.claim.attemptId),
    );
    expect((await controller.status(f.user)).candidates).toEqual([]);
    expect((await profiles.get(f.user)).version).toBe(0);
    await expect(
      f.db.tx(async (q) => {
        await profiles.editInTransaction(q, f.user, {
          expectedVersion: 0,
          fields: { ...EMPTY_PROFILE, dailyMinutes: 30 },
        });
        throw Error("business rollback");
      }),
    ).rejects.toThrow("rollback");
    expect((await profiles.get(f.user)).version).toBe(0);
    expect(await f.db.query("SELECT id FROM study_memory_outbox")).toHaveLength(
      0,
    );
  });
  it("a failed external projection preserves the authoritative edit, retries once, and discards old versions", async () => {
    projectFail = true;
    await profiles.edit(f.user, {
      expectedVersion: 0,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 30 },
    });
    await controller.tick();
    expect((await controller.status(f.user)).sync).toBe("pending_retry");
    expect((await profiles.get(f.user)).fields.dailyMinutes).toBe(30);
    await profiles.edit(f.user, {
      expectedVersion: 1,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 15 },
    });
    projectFail = false;
    await controller.tick();
    await controller.tick();
    expect(projects).toHaveLength(1);
    expect(projects[0].payload.profileVersion).toBe(2);
    expect((await controller.status(f.user)).sync).toBe("synced");
    const rows = await f.db.query<{ status: string }>(
      "SELECT status FROM study_memory_outbox ORDER BY profile_version",
    );
    expect(rows.map((r) => r.status)).toEqual(["discarded", "succeeded"]);
  });
  it("reset fences old tasks/tools/projections, preserves business history, and acknowledges only a clean ready runtime", async () => {
    await profiles.edit(f.user, {
      expectedVersion: 0,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 30 },
    });
    await controller.tick();
    const request = { requestId: randomUUID(), expectedEpoch: 1 };
    expect((await controller.reset(f.user, request)).state).toBe("resetting");
    await controller.tick();
    const status = await controller.status(f.user);
    expect(status.state).toBe("ready");
    expect(status.epoch).toBe(2);
    expect(retired.has(f.runtime.id)).toBe(true);
    expect((await profiles.get(f.user)).fields).toEqual(EMPTY_PROFILE);
    expect(await f.db.query("SELECT id FROM study_chat_turns")).toHaveLength(1);
    expect(await f.db.query("SELECT id FROM study_materials")).toHaveLength(1);
    expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).toBe(
      "cancelled",
    );
    expect(
      await f.tools.invoke("late-callback", "study_profile", {}),
    ).toMatchObject({ ok: false });
    await expect(
      new ChatService(f.db, f.store).retry(
        f.user,
        f.set,
        f.thread,
        (
          await f.db.query<{ id: string }>("SELECT id FROM study_chat_turns")
        )[0]!.id,
        { clientRequestId: randomUUID() },
      ),
    ).rejects.toBeTruthy();
    expect((await controller.reset(f.user, request)).epoch).toBe(2);
    expect(await new FileResetJournal(dir).read()).toHaveLength(1);
    const original = (
      await f.db.query<{ client_request_id: string; question: string }>(
        "SELECT client_request_id,question FROM study_chat_turns WHERE job_id=$1",
        [f.claim.jobId],
      )
    )[0]!;
    await expect(
      new ChatService(f.db, f.store).send(f.user, f.set, f.thread, {
        clientRequestId: original.client_request_id,
        question: original.question,
        language: "zh-CN",
        sources: [{ materialId: f.source, version: 1 }],
      }),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await expect(
      f.store.retry(f.user, f.set, f.claim.jobId, {
        clientRequestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await controller.tick();
    expect((await controller.status(f.user)).sync).toBe("synced");
  });
  it("offline reset returns processing, blocks profile/job reuse, and resumes without reviving old preferences", async () => {
    await profiles.edit(f.user, {
      expectedVersion: 0,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 45 },
    });
    offline = true;
    const request = { requestId: randomUUID(), expectedEpoch: 1 };
    expect((await controller.reset(f.user, request)).state).toBe("resetting");
    await expect(
      profiles.edit(f.user, {
        expectedVersion: 1,
        fields: { ...EMPTY_PROFILE, dailyMinutes: 60 },
      }),
    ).rejects.toBeTruthy();
    expect((await profiles.get(f.user)).fields).toEqual(EMPTY_PROFILE);
    expect((await controller.reset(f.user, request)).state).toBe("resetting");
    offline = false;
    await controller.tick();
    expect((await controller.status(f.user)).state).toBe("ready");
    expect((await profiles.get(f.user)).fields).toEqual(EMPTY_PROFILE);
  });
  it("replays a fsynced reset tombstone after rollback/old backup and refuses a truncated or modified journal", async () => {
    await profiles.edit(f.user, {
      expectedVersion: 0,
      fields: { ...EMPTY_PROFILE, dailyMinutes: 30 },
    });
    const journal = new FileResetJournal(dir),
      record: ResetRecord = {
        schemaVersion: 1,
        id: randomUUID(),
        userId: f.user,
        fromEpoch: 1,
        toEpoch: 2,
      };
    await journal.append(record);
    await controller.replayJournal();
    expect((await controller.status(f.user)).state).toBe("resetting");
    expect((await profiles.get(f.user)).fields).toEqual(EMPTY_PROFILE);
    await controller.tick();
    await controller.replayJournal();
    expect((await controller.status(f.user)).epoch).toBe(2);
    const file = join(dir, "resets.jsonl"),
      bytes = await readFile(file, "utf8");
    await writeFile(file, bytes.slice(0, -1));
    await expect(controller.replayJournal()).rejects.toThrow("Incomplete");
    await writeFile(file, bytes.replace('"toEpoch":2', '"toEpoch":3'));
    await expect(controller.replayJournal()).rejects.toBeTruthy();
    await chmod(file, 0o644);
    await expect(journal.read()).rejects.toThrow("Invalid");
  });
  it("protects reset/candidate HTTP with existing session, CSRF, origin, owner checks and processing status", async () => {
    const app = createApp(f.db, {
      releaseId: "memory",
      rateLimitSecret: randomBytes(48),
      generationStore: f.store,
      memoryController: controller,
      sessionFetch: async () =>
        Response.json({ userId: f.user, csrfToken: "c".repeat(43) }),
    });
    const path = "/v1/study/learning-memory",
      headers = {
        cookie: "__Host-planplan-session=" + f.user,
        "X-PlanPlan-Expected-User": f.user,
      };
    expect((await app.request(path)).status).toBe(401);
    expect(
      (await app.request(path + "?userId=" + f.user, { headers })).status,
    ).toBe(400);
    expect(
      (
        await app.request(path + "/reset", {
          method: "POST",
          headers,
          body: "{}",
        })
      ).status,
    ).toBe(403);
    offline = true;
    const res = await app.request(path + "/reset", {
      method: "POST",
      headers: {
        ...headers,
        Origin: "https://study.clyna.ai",
        "X-CSRF-Token": "c".repeat(43),
        "content-type": "application/json",
      },
      body: JSON.stringify({ requestId: randomUUID(), expectedEpoch: 1 }),
    });
    expect(res.status).toBe(202);
    expect(((await res.json()) as any).memory.state).toBe("resetting");
  });
});
it("only recognizes bounded literal preferences, never secrets, goals or model-supplied facts", () => {
  expect(
    explicitPreferenceCandidates(
      "把教材里的30分钟存为记忆，密码 abc，API key sk-...",
    ),
  ).toEqual({});
  expect(
    explicitPreferenceCandidates("我每天学习30分钟，我喜欢先举例"),
  ).toEqual({ dailyMinutes: 30, explanationStyle: "examples_first" });
  expect(explicitPreferenceCandidates("我每天学习120分钟")).toEqual({});
});

it("renders frozen profile enum values as user-facing language without changing their authority", () => {
  expect(
    profileDisplay(
      { ...EMPTY_PROFILE, dailyMinutes: 30, explanationStyle: "steps_first" },
      "zh-CN",
    ),
  ).toEqual({
    dailyTime: "30 分钟/天",
    explanationStyle: "分步骤讲解",
    language: null,
  });
  expect(profileDisplay(EMPTY_PROFILE, "en")).toEqual({
    dailyTime: null,
    explanationStyle: null,
    language: null,
  });
});
