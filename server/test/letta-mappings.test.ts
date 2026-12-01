import { createHash, randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, it, expect } from "vitest";
import type { Db } from "../src/db/db.js";
import { migrate, checkMigrations } from "../src/db/migrations.js";
import { LETTA_TABLES } from "../src/db/letta-schema.js";
import { LettaMappings, sourceScopeHash } from "../src/letta/mappings.js";
import { GenerationStore } from "../src/generation/store.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import {
  DEFAULT_GENERATION_POLICY,
  type ClaimedGeneration,
} from "../src/generation/types.js";
import { ChatService } from "../src/services/chat.js";
import { LearningProfileService } from "../src/services/learning-profile.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { openTestDb, dropAdditionsAfter } from "./database.js";
const body = "城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。";
describe("durable Letta ownership, scope and memory epoch mappings", () => {
  let db: Db,
    user: string,
    bob: string,
    set: string,
    otherSet: string,
    thread: string,
    mapping: LettaMappings,
    store: GenerationStore,
    claim: ClaimedGeneration;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>(
      "INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id",
    );
    user = users[0]!.id;
    bob = users[1]!.id;
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "A的资料",
      })
    ).studySet.id;
    otherSet = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "另一课程",
      })
    ).studySet.id;
    const material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "原文",
        body,
      })
    ).material;
    store = new GenerationStore(
      db,
      DEFAULT_GENERATION_POLICY,
      generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
    );
    const chats = new ChatService(db, store);
    thread = (await chats.create(user, set, { clientRequestId: randomUUID() }))
      .thread.id;
    await chats.send(user, set, thread, {
      clientRequestId: randomUUID(),
      question: "不透水路面对径流的影响？",
      language: "zh-CN",
      sources: [{ materialId: material.id, version: 1 }],
    });
    claim = (await store.claim())!;
    mapping = new LettaMappings(db);
  }, 30000);
  afterEach(async () => db.close());
  async function ready() {
    const runtime = await mapping.ensureRuntime(user);
    await mapping.bindAgent(user, runtime.id, "agent-local-fixture");
    const context = await mapping.ensureConversation(
      user,
      set,
      thread,
      claim.snapshot.sources,
    );
    await mapping.bindConversation(user, context.id, "local-conv-2");
    await mapping.freezeJob(user, set, claim.jobId, thread);
    return { runtime, context };
  }
  it("serializes concurrent user initialization and preserves immutable server-generated runtime identity", async () => {
    const [a, b] = await Promise.all([
      mapping.ensureRuntime(user),
      new LettaMappings(db).ensureRuntime(user),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.runtime_key).toMatch(/^[a-f0-9-]{36}$/);
    expect(a.user_id).toBe(user);
    expect(a.epoch).toBe(1);
    await expect(
      db.query("UPDATE study_letta_runtimes SET runtime_key=$2 WHERE id=$1", [
        a.id,
        randomUUID(),
      ]),
    ).rejects.toBeTruthy();
    await mapping.bindAgent(user, a.id, "agent-local-a");
    await expect(
      mapping.bindAgent(user, a.id, "agent-local-b"),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await expect(
      mapping.bindAgent(bob, a.id, "agent-local-a"),
    ).rejects.toMatchObject({ code: "not_found" });
  });
  it("versions thread/source/epoch contexts and permits identical canonical IDs in separate runtimes", async () => {
    const { runtime, context } = await ready();
    const [a, b] = await Promise.all([
      mapping.ensureConversation(user, set, thread, claim.snapshot.sources),
      mapping.ensureConversation(user, set, thread, claim.snapshot.sources),
    ]);
    expect(a.id).toBe(context.id);
    expect(b.id).toBe(context.id);
    const rotated = await mapping.ensureConversation(
      user,
      set,
      thread,
      claim.snapshot.sources,
      { rotate: true },
    );
    expect(rotated.context_version).toBe(2);
    expect(rotated.external_conversation_id).toBeNull();
    expect(
      (
        await db.query<{ active: boolean }>(
          "SELECT active FROM study_letta_conversations WHERE id=$1",
          [context.id],
        )
      )[0]!.active,
    ).toBe(false);
    const bSet = (
      await createStudySet(db, bob, {
        clientRequestId: randomUUID(),
        title: "B",
      })
    ).studySet.id;
    const bChats = new ChatService(db, store),
      bThread = (
        await bChats.create(bob, bSet, { clientRequestId: randomUUID() })
      ).thread.id;
    const other = await mapping.ensureRuntime(bob);
    await mapping.bindAgent(bob, other.id, "agent-local-fixture");
    const bMaterial = (
      await createTextMaterial(db, bob, bSet, {
        clientRequestId: randomUUID(),
        title: "B原文",
        body,
      })
    ).material;
    const bSources = [
      {
        materialId: bMaterial.id,
        version: 1,
        bodySha256: createHash("sha256").update(body).digest("hex"),
      },
    ];
    await expect(
      mapping.ensureConversation(bob, bSet, bThread, claim.snapshot.sources),
    ).rejects.toMatchObject({ code: "not_found" });
    const bContext = await mapping.ensureConversation(
      bob,
      bSet,
      bThread,
      bSources,
    );
    await mapping.bindConversation(bob, bContext.id, "local-conv-2");
    expect(other.id).not.toBe(runtime.id);
    await expect(
      mapping.ensureConversation(
        user,
        otherSet,
        thread,
        claim.snapshot.sources,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });
  it("gives a changed material selection a separate context while preserving the frozen request", async () => {
    const {context}=await ready();
    const material=(await createTextMaterial(db,user,set,{clientRequestId:randomUUID(),title:'另一份资料',body})).material;
    const changed=await mapping.ensureConversation(user,set,thread,[{materialId:material.id,version:1,bodySha256:createHash('sha256').update(body).digest('hex')}]);
    expect(changed.id).not.toBe(context.id);expect(changed.source_scope_sha256).not.toBe(context.source_scope_sha256);
    await mapping.bindConversation(user,changed.id,'local-conv-3');
    await expect(mapping.intent(claim,changed.id)).rejects.toMatchObject({code:'job_conflict'});
    expect((await mapping.intent(claim,context.id)).submission.conversation_id).toBe(context.id);
  });
  it("records an immutable submission intent once per attempt with optional run IDs and scoped event deduplication", async () => {
    const { context } = await ready();
    const first = await mapping.intent(claim, context.id),
      second = await mapping.intent(claim, context.id);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(first.submission.otid).toBe(second.submission.otid);
    expect(first.submission.status).toBe("intent");
    expect(first.submission.run_ids).toEqual([]);
    await expect(
      db.query("UPDATE study_letta_submissions SET otid=$2 WHERE id=$1", [
        first.submission.id,
        randomUUID(),
      ]),
    ).rejects.toBeTruthy();
    const connection = randomUUID();
    await db.query(
      "INSERT INTO study_letta_events(submission_id,user_id,event_key,connection_key,sequence,kind,checkpoint) VALUES($1,$2,'e1',$3,1,'accepted','{}')",
      [first.submission.id, user, connection],
    );
    await expect(
      db.query(
        "INSERT INTO study_letta_events(submission_id,user_id,event_key,connection_key,sequence,kind,checkpoint) VALUES($1,$2,'e1',$3,2,'accepted','{}')",
        [first.submission.id, user, connection],
      ),
    ).rejects.toBeTruthy();
    await db.query(
      "INSERT INTO study_letta_events(submission_id,user_id,event_key,connection_key,sequence,kind,checkpoint) VALUES($1,$2,'e2',$3,1,'accepted','{}')",
      [first.submission.id, user, randomUUID()],
    );
    await expect(
      mapping.intent({ ...claim, leaseToken: randomUUID() }, context.id),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await expect(
      mapping.intent(
        {
          ...claim,
          snapshot: {
            ...claim.snapshot,
            config: { language: "zh-CN", question: "替换问题", history: [] },
          },
        },
        context.id,
      ),
    ).rejects.toMatchObject({ code: "job_conflict" });
  });
  it("freezes the confirmed profile version and rejects attempts to revive an old job after a memory reset", async () => {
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
    const { context } = await ready();
    await profiles.edit(user, {
      expectedVersion: 1,
      fields: {
        goal: "新目标",
        dailyMinutes: 15,
        language: "en",
        explanationStyle: "concise",
      },
    });
    const [frozen] = await db.query<{
      profile_version: number;
      profile_fields: { dailyMinutes: number };
    }>("SELECT * FROM study_letta_job_contexts WHERE job_id=$1", [claim.jobId]);
    expect(frozen!.profile_version).toBe(1);
    expect(frozen!.profile_fields.dailyMinutes).toBe(30);
    await db.exec("UPDATE study_memory_epochs SET state='revoked'");
    await db.query(
      "INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,2,'resetting')",
      [user],
    );
    await expect(mapping.ensureRuntime(user)).rejects.toMatchObject({
      code: "job_conflict",
    });
    await db.exec(
      "UPDATE study_memory_epochs SET state='active' WHERE epoch=2",
    );
    const next = await mapping.ensureRuntime(user);
    expect(next.epoch).toBe(2);
    await expect(
      mapping.bindConversation(user, context.id, "local-conv-2"),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      mapping.freezeJob(user, set, claim.jobId, thread),
    ).rejects.toMatchObject({ code: "job_conflict" });
    await expect(mapping.intent(claim, context.id)).rejects.toMatchObject({
      code: "job_conflict",
    });
  });
  it("constrains cross-user/cross-set writes and rejects candidates from incomplete business results", async () => {
    const { runtime } = await ready();
    await mapping.ensureRuntime(bob);
    await expect(
      db.query(
        "INSERT INTO study_letta_conversations(user_id,epoch,runtime_id,study_set_id,thread_id,source_scope_sha256,context_version) VALUES($1,1,$2,$3,$4,$5,9)",
        [bob, runtime.id, set, thread, "a".repeat(64)],
      ),
    ).rejects.toBeTruthy();
    await expect(
      db.query(
        "INSERT INTO study_memory_candidates(user_id,epoch,job_id,attempt_id,field_key,value,provenance) VALUES($1,1,$2,$3,'dailyMinutes','30','explicit')",
        [user, claim.jobId, claim.attemptId],
      ),
    ).rejects.toBeTruthy();
    await expect(
      db.query(
        "INSERT INTO study_memory_outbox(user_id,epoch,profile_version,payload,payload_sha256) VALUES($1,1,100,'{}',$2)",
        [user, "a".repeat(64)],
      ),
    ).rejects.toBeTruthy();
  });
  it("deletes all user-owned mappings and audit rows with the account without touching other accounts", async () => {
    await ready();
    await mapping.ensureRuntime(bob);
    await db.query("DELETE FROM users WHERE id=$1", [user]);
    for (const table of LETTA_TABLES)
      expect(
        await db.query(`SELECT 1 FROM ${table} WHERE user_id=$1`, [user]),
      ).toHaveLength(0);
    expect((await mapping.ensureRuntime(bob)).user_id).toBe(bob);
  });
  it("upgrades real v22 history in both engines, repeats safely and rejects guard/schema drift", async () => {
    await dropAdditionsAfter(db, 22);
    const before = await db.query(
      "SELECT * FROM studyc_schema_migrations ORDER BY version",
    );
    await migrate(db);
    await migrate(db);
    await checkMigrations(db);
    expect(
      await db.query(
        "SELECT * FROM studyc_schema_migrations WHERE version<=22 ORDER BY version",
      ),
    ).toEqual(before);
    await db.exec(
      "CREATE OR REPLACE FUNCTION studyc_letta_guard() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql",
    );
    await expect(checkMigrations(db)).rejects.toThrow("drift");
  });
});
it("hashes immutable selected versions without depending on order, titles, or source labels", () => {
  const a = {
      materialId: randomUUID(),
      version: 1,
      bodySha256: createHash("sha256").update("a").digest("hex"),
    },
    b = {
      materialId: randomUUID(),
      version: 2,
      bodySha256: createHash("sha256").update("b").digest("hex"),
    };
  expect(sourceScopeHash([a, b])).toBe(sourceScopeHash([b, a]));
  expect(sourceScopeHash([a])).not.toBe(
    sourceScopeHash([{ ...a, version: 2 }]),
  );
  expect(() => sourceScopeHash([a, a])).toThrow();
});
