import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import {
  createStudySet,
  createTextMaterial,
  updateTextMaterial,
} from "../src/services/study-data.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  NOT_SENT_USAGE,
  type GenerationProvider,
  type GenerationSnapshot,
  type ClaimedGeneration,
} from "../src/generation/types.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { GenerationCallLedger } from "../src/generation/call-ledger.js";
import { withChapterPlans } from "../src/generation/chapter-plans.js";
import {
  chapterChild,
  validChapterSnapshot,
} from "../src/generation/chapter-snapshot.js";
import { snapshotCitation } from "../src/generation/retrieval-snapshot.js";
import { validSnapshot } from "../src/generation/provider.js";
import { SlimPlanService } from "../src/services/slim-plans.js";
import { TrashService } from "../src/services/trash.js";
const config = generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
  policy = {
    ...DEFAULT_GENERATION_POLICY,
    userDailyTokens: 1000000,
    globalDailyTokens: 10000000,
  };
// Synthetic repetition makes every exclusive middle/rear fact occur beyond the
// former prefix budget, while first/last chapter samples remain original text.
export const longChapterBody = (i: number) =>
  `# 第一章 基础 ${i}\n河流${i}的源头来自高山积雪，观测编号为前部-${i}。\n` +
  "连续气象观测用于记录水的运动与温度变化。".repeat(1000) +
  `\n# 第二章 过程 ${i}\n河流${i}的中段具有湿地滞洪功能，观测编号为中部-${i}。\n` +
  "季节变化影响地表径流速度与植被覆盖范围。".repeat(1000) +
  `\n# 第三章 应用 ${i}\n河流${i}的末端通过透水铺装增加下渗，后部独有标记为雪松-${i}。保护湿地可以降低洪峰流量。`;
describe("versioned bounded chapter summaries and plan coverage", () => {
  let db: Db,
    user: string,
    bob: string,
    set: string,
    material: string,
    store: GenerationStore,
    calls: GenerationSnapshot[],
    failAt: number,
    cancel: AbortController | undefined;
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
        title: "章节计划",
      })
    ).studySet.id;
    material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "河流资料一",
        body: longChapterBody(1),
      })
    ).material.id;
    store = new GenerationStore(db, policy, config, { chapterPlans: true });
    calls = [];
    failAt = 0;
    cancel = undefined;
  });
  const input = () => ({
    clientRequestId: randomUUID(),
    kind: "study_outline" as const,
    sources: [{ materialId: material, version: 1 }],
    config: {
      language: "zh-CN" as const,
      pointCount: 3,
      learningGoal: "从前中后章节学习",
      dailyMinutes: 30,
    },
  });
  function raw(): GenerationProvider {
    return {
      config,
      async generate(c, signal) {
        calls.push(c.snapshot);
        if (calls.length === failAt)
          return {
            status: "failed",
            result: null,
            errorCode: "provider_rate_limited",
            usage: { ...NOT_SENT_USAGE },
          };
        const selected = c.snapshot.chapterPlan!.chapters.filter(
            (x) => x.selected,
          ),
          count =
            "pointCount" in c.snapshot.config
              ? c.snapshot.config.pointCount
              : 1;
        const points = Array.from({ length: count }, (_, i) => {
          const ch = selected[Math.min(selected.length - 1, i)]!,
            source = c.snapshot.sources.find(
              (s) => s.sourceId === ch.sourceId,
            )!,
            sp = source.retrieval!.segments.find((s) =>
              ch.fragmentKeys.includes(s.chunkKey),
            )!;
          return {
            text: "解释原文中的水文观测和透水铺装作用，并依据原文进行独立回忆。",
            citations: [
              snapshotCitation(
                source,
                source.body.slice(sp.contextStart, sp.contextEnd),
              ),
            ],
          };
        });
        cancel?.abort();
        return {
          status: "succeeded",
          result: { schemaVersion: 1, title: "章节概要与计划", points },
          errorCode: null,
          usage: {
            state: "reported",
            inputTokens: 100,
            outputTokens: 30,
            totalTokens: 130,
            costCredits: null,
            providerRequestId: null,
          },
        };
      },
    };
  }
  const provider = () =>
    withChapterPlans(db, raw(), new GenerationCallLedger(db));
  async function execute() {
    const c = (await store.claim())!;
    expect(c).toBeTruthy();
    const out = await provider().generate(c, new AbortController().signal);
    await store.settle(c, out);
    return { c, out, job: await store.get(user, set, c.jobId) };
  }
  it("freezes all front/middle/rear chapters from three long sources with real offsets and bounded samples", async () => {
    const sources = [{ materialId: material, version: 1 }];
    for (let i = 2; i <= 3; i++)
      sources.push({
        materialId: (
          await createTextMaterial(db, user, set, {
            clientRequestId: randomUUID(),
            title: `河流资料${i}`,
            body: longChapterBody(i),
          })
        ).material.id,
        version: 1,
      });
    const made = await store.create(user, set, { ...input(), sources });
    const s = made.job.inputSnapshot!;
    expect(s.schemaVersion).toBe(3);
    expect(validSnapshot(s)).toBe(true);
    expect(s.chapterPlan!.chapters).toHaveLength(9);
    expect(s.chapterPlan!.chapters.every((c) => c.selected)).toBe(true);
    expect(
      s.sources.reduce((n, s) => n + Buffer.byteLength(s.body), 0),
    ).toBeLessThanOrEqual(32768);
    for (const source of s.sources) {
      const original = (
        await db.query<{ body: string }>(
          "SELECT body FROM study_material_versions WHERE material_id=$1 AND version=1",
          [source.materialId],
        )
      )[0]!.body;
      expect(source.body).toContain("雪松-");
      expect(
        source.retrieval!.segments.some((x) => x.originalStart > 32768),
      ).toBe(true);
      for (const a of source.retrieval!.segments)
        expect(source.body.slice(a.contextStart, a.contextEnd)).toBe(
          original.slice(a.originalStart, a.originalEnd),
        );
    }
    const done = await execute();
    expect(done.out.status).toBe("succeeded");
    expect(calls).toHaveLength(10);
    expect(calls.at(-1)!.chapterPlan!.guidance).toHaveLength(9);
    expect(done.job.chapterCoverage).toMatchObject({
      totalChapters: 9,
      processedChapters: 9,
      coveredChapters: 3,
    });
    const ledger = await db.query<{ purpose: string; status: string }>(
      "SELECT purpose,status FROM study_ai_calls WHERE attempt_id=$1",
      [done.c.attemptId],
    );
    expect(ledger.filter((x) => x.purpose === "chapter_summary")).toHaveLength(
      9,
    );
    expect(ledger.filter((x) => x.purpose === "outline")).toHaveLength(1);
    expect(ledger.every((x) => x.status === "reported")).toBe(true);
  });
  it("reuses verified summaries without billing again and preserves source-version keys", async () => {
    await store.create(user, set, input());
    await execute();
    expect(calls).toHaveLength(4);
    calls = [];
    const second = await store.create(user, set, input());
    const done = await execute();
    expect(calls).toHaveLength(1);
    expect(
      done.job.chapterCoverage!.chapters.every((c) => c.status === "cached"),
    ).toBe(true);
    expect(second.job.inputSnapshot!.chapterPlan!.chapters).toEqual(
      done.c.snapshot.chapterPlan!.chapters,
    );
    const changed = await updateTextMaterial(db, user, set, material, {
      version: 1,
      title: "河流资料一",
      body: longChapterBody(9),
    });
    const next = await store.create(user, set, {
      ...input(),
      sources: [{ materialId: material, version: changed.version }],
    });
    expect(next.job.inputSnapshot!.chapterPlan!.chapters[0]!.key).not.toBe(
      second.job.inputSnapshot!.chapterPlan!.chapters[0]!.key,
    );
    await execute();
    expect(calls).toHaveLength(5);
  });
  it("keeps completed child cache after failure; retry uses old immutable source rather than the latest edit", async () => {
    const made = await store.create(user, set, input());
    failAt = 2;
    const first = await execute();
    expect(first.job.status).toBe("failed");
    expect(first.job.chapterCoverage).toMatchObject({
      processedChapters: 1,
      coveredChapters: 0,
    });
    await updateTextMaterial(db, user, set, material, {
      version: 1,
      title: "新版",
      body: longChapterBody(8),
    });
    await store.retry(user, set, made.job.id, {
      clientRequestId: randomUUID(),
    });
    failAt = 0;
    calls = [];
    const retried = await execute();
    expect(retried.job.status).toBe("succeeded");
    expect(retried.c.snapshot.sources[0]!.version).toBe(1);
    expect(calls).toHaveLength(3);
    expect(
      retried.job.chapterCoverage!.chapters.filter(
        (c) => c.status === "cached",
      ),
    ).toHaveLength(1);
    expect(
      (
        await db.query("SELECT id FROM study_ai_calls WHERE job_id=$1", [
          made.job.id,
        ])
      ).length,
    ).toBe(5);
  });
  it("does not persist a late summary or dispatch another child after cancellation", async () => {
    await store.create(user, set, input());
    const c = (await store.claim())!;
    cancel = new AbortController();
    const out = await provider().generate(c, cancel.signal);
    expect(out.status).toBe("cancelled");
    expect(calls).toHaveLength(1);
    expect(
      await db.query(
        "SELECT cache_key FROM study_chapter_summaries WHERE user_id=$1",
        [user],
      ),
    ).toHaveLength(0);
    expect(
      await db.query("SELECT id FROM study_ai_calls WHERE attempt_id=$1", [
        c.attemptId,
      ]),
    ).toHaveLength(1);
  });
  it("rejects cache reads after trash, cross-user reads and citation coordinates fabricated from a summary", async () => {
    const made = await store.create(user, set, input());
    await execute();
    await expect(store.get(bob, set, made.job.id)).rejects.toMatchObject({
      code: "not_found",
    });
    await store.create(user, set, input());
    const c = (await store.claim())!;
    await new TrashService(db, store).change(user, set, {
      clientRequestId: randomUUID(),
      version: 0,
      deleted: true,
    });
    const out = await provider().generate(c, new AbortController().signal);
    expect(out.status).toBe("failed");
    expect(calls).toHaveLength(4);
  });
  it("stops at the real per-call quota without losing already charged child usage", async () => {
    await store.create(user, set, input());
    const c = (await store.claim())!,
      ledger = new GenerationCallLedger(db, {
        userCalls: 1,
        globalCalls: 100,
        userTokens: 100000,
        globalTokens: 1000000,
        userCnyMicros: 1000000,
        globalCnyMicros: 10000000,
      });
    const out = await withChapterPlans(db, raw(), ledger).generate(
      c,
      new AbortController().signal,
    );
    await store.settle(c, out);
    expect(out.errorCode).toBe("quota_exceeded");
    expect(calls).toHaveLength(1);
    expect(out.usage).toMatchObject({ state: "reported", totalTokens: 130 });
    const job = await store.get(user, set, c.jobId);
    expect(job.chapterCoverage).toMatchObject({
      processedChapters: 1,
      coveredChapters: 0,
    });
    expect(
      await db.query("SELECT id FROM study_ai_calls WHERE attempt_id=$1", [
        c.attemptId,
      ]),
    ).toHaveLength(1);
  });
  it("does not reuse a cache across a revoked lease and forbids mutation of verified summaries", async () => {
    await store.create(user, set, input());
    await execute();
    const row = (
      await db.query<{ cache_key: string }>(
        "SELECT cache_key FROM study_chapter_summaries WHERE user_id=$1",
        [user],
      )
    )[0]!;
    await expect(
      db.query(
        "UPDATE study_chapter_summaries SET result='{}' WHERE cache_key=$1",
        [row.cache_key],
      ),
    ).rejects.toThrow();
    await store.create(user, set, input());
    const c = (await store.claim())!;
    await db.query(
      "UPDATE study_generation_attempts SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
      [c.attemptId],
    );
    const out = await provider().generate(c, new AbortController().signal);
    expect(out.status).toBe("failed");
    expect(calls).toHaveLength(4);
  });
  it("rejects mixed schemas, synthetic chapter ranges and summaries as evidence", async () => {
    const made = await store.create(user, set, input()),
      s = made.job.inputSnapshot!;
    const child = chapterChild(s, s.chapterPlan!.chapters[0]!.key);
    expect(validChapterSnapshot(child)).toBe(true);
    const bad = structuredClone(s);
    bad.chapterPlan!.chapters[0]!.end = 0;
    expect(validChapterSnapshot(bad)).toBe(false);
    expect(validSnapshot({ ...s, schemaVersion: 1 })).toBe(false);
    expect(() =>
      snapshotCitation(
        s.sources[0]!,
        "模型概要并不是原文中的逐字证据，不得伪造引用。",
      ),
    ).toThrow();
  });
  it("labels omitted chapters and uncitable repetitive chapters explicitly without dispatch", async () => {
    const body = Array.from(
      { length: 90 },
      (_, i) => `# 第${i + 1}节\n章节${i}讨论独立的观测记录及植物蒸腾过程。`,
    ).join("\n");
    await updateTextMaterial(db, user, set, material, {
      version: 1,
      title: "九十章",
      body,
    });
    const made = await store.create(user, set, {
      ...input(),
      sources: [{ materialId: material, version: 2 }],
    });
    expect(made.job.chapterCoverage).toMatchObject({
      totalChapters: 90,
      unlistedChapters: 30,
      processedChapters: 0,
      coveredChapters: 0,
    });
    expect(
      made.job.inputSnapshot!.chapterPlan!.chapters.filter((c) => c.selected),
    ).toHaveLength(9);
    expect(
      made.job.inputSnapshot!.chapterPlan!.chapters.at(-1)!.title,
    ).toContain("90");
  });
});
