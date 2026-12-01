import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { randomUUID } from "node:crypto";
import type { Db } from "../src/db/db.js";
import { openTestDb } from "./database.js";
import {
  createStudySet,
  createTextMaterial,
  updateTextMaterial,
} from "../src/services/study-data.js";
import {
  MaterialRetrievalService,
  selectRetrieval,
} from "../src/services/material-retrieval.js";
import { MaterialIndexService } from "../src/services/material-index.js";
import { retrievalBodies, retrievalCases } from "./fixtures/retrieval-cases.js";
import {
  validateRetrievedSource,
  validateRetrievalAuthority,
  snapshotCitation,
  validRetrievedSnapshot,
} from "../src/generation/retrieval-snapshot.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  NOT_SENT_USAGE,
  type GenerationSnapshot,
} from "../src/generation/types.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { ChatService } from "../src/services/chat.js";
import { createPassageGrounding } from "../src/generation/passage-grounding.js";
import {
  validateGenerationOutput,
  generationResultSchema,
} from "../src/generation/provider.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import { LettaMappings } from "../src/letta/mappings.js";
import { LettaExecutionStore } from "../src/letta/execution-store.js";
import { LettaToolGateway } from "../src/letta/tools.js";
import { TrashService } from "../src/services/trash.js";
describe("fixed 20-question source-scoped lexical retrieval acceptance", () => {
  let db: Db,
    user: string,
    set: string,
    materials: string[],
    retrieval: MaterialRetrievalService;
  beforeAll(async () => {
    db = await openTestDb();
    user = (
      await db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT) RETURNING id",
      )
    )[0]!.id;
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "固定检索验收",
      })
    ).studySet.id;
    materials = [];
    for (const [i, body] of retrievalBodies.entries())
      materials.push(
        (
          await createTextMaterial(db, user, set, {
            clientRequestId: randomUUID(),
            title: "长期资料 " + i,
            body,
          })
        ).material.id,
      );
    retrieval = new MaterialRetrievalService(db);
  }, 30000);
  afterAll(async () => db.close());
  it.each(retrievalCases)(
    "$id: retrieves the selected version or explicitly has no matching answer",
    async (c) => {
      const r = await db.tx((q) =>
        retrieval.snapshot(
          q,
          user,
          set,
          [{ materialId: materials[c.source]!, version: 1 }],
          c.question,
        ),
      );
      const source = r.sources[0]!;
      expect(Buffer.byteLength(source.body)).toBeLessThanOrEqual(32768);
      validateRetrievalAuthority(source, retrievalBodies[c.source]!);
      if (c.answer) {
        expect(source.body).toContain(c.answer);
        expect(source.retrieval!.selectionReason).toBe("matched");
        if (c.tail) {
          const position = retrievalBodies[c.source]!.indexOf(c.answer);
          expect(
            Buffer.byteLength(retrievalBodies[c.source]!.slice(0, position)),
          ).toBeGreaterThan(32768);
          expect(
            source.retrieval!.segments.some(
              (s) =>
                s.originalStart <= position &&
                s.originalEnd >= position + c.answer!.length,
            ),
          ).toBe(true);
        }
      } else {
        expect(source.retrieval!.selectionReason).toBe("fallback");
        if (c.id === "missing-unselected")
          expect(source.body).not.toContain("白桦-291");
      }
    },
  );
});
describe("retrieval snapshots, original coordinates and lease-scoped tools", () => {
  let db: Db,
    user: string,
    bob: string,
    set: string,
    material: string,
    store: GenerationStore,
    chat: ChatService,
    thread: string;
  const body =
    "# 前部\n原始开篇内容。\n" +
    "背景说明与中英文混合文本 😀。\n".repeat(2500) +
    "\n# 后部证据\n终章观测站的校验编号是雪松-618，透水铺装可以促进雨水下渗。";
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
        title: "长文",
      })
    ).studySet.id;
    material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "长资料",
        body,
      })
    ).material.id;
    store = new GenerationStore(
      db,
      DEFAULT_GENERATION_POLICY,
      lettaProviderConfig("letta-retrieval-v3"),
      { retrieval: true },
    );
    chat = new ChatService(db, store);
    thread = (await chat.create(user, set, { clientRequestId: randomUUID() }))
      .thread.id;
  }, 30000);
  afterEach(async () => db.close());
  const input = () => ({
    clientRequestId: randomUUID(),
    question: "终章观测站的校验编号是什么？",
    language: "zh-CN" as const,
    sources: [{ materialId: material, version: 1 }],
  });
  it("freezes bounded fragments with original offsets, rejects hidden/synthetic quotes and persists only canonical coordinates", async () => {
    const sent = await chat.send(user, set, thread, input()),
      claim = (await store.claim())!,
      snapshot = claim.snapshot;
    expect(snapshot.schemaVersion).toBe(2);
    expect(validRetrievedSnapshot(snapshot)).toBe(true);
    const source = snapshot.sources[0]!,
      grounding = createPassageGrounding(
        snapshot,
        generationResultSchema(snapshot),
      );
    const passage = grounding.sources[0]!.passages.find((p) =>
      p.text.includes("雪松-618"),
    )!;
    const result = validateGenerationOutput(
      grounding.resolve(
        JSON.stringify({
          answer: "校验编号是雪松-618。",
          citations: [{ evidenceId: passage.evidenceId }],
          insufficientEvidence: false,
        }),
      ),
      snapshot,
    );
    expect("citations" in result && result.citations[0]!.start).toBeGreaterThan(
      32768,
    );
    if ("citations" in result) {
      const c = result.citations[0]!;
      expect(body.slice(c.start, c.end)).toBe(c.quote);
      expect(() =>
        snapshotCitation(source, "背景说明与中英文混合文本 😀。"),
      ).toThrow();
      expect(() => snapshotCitation(source, "未提供给模型的原文")).toThrow();
    }
    expect(() =>
      grounding.resolve(
        JSON.stringify({ citations: [{ evidenceId: "s9-p1" }] }),
      ),
    ).toThrow();
    expect(sent.job.id).toBe(claim.jobId);
    // No native submission can be forged merely with a valid final object.
    await store.settle(claim, {
      status: "succeeded",
      result,
      errorCode: null,
      usage: { ...NOT_SENT_USAGE },
    });
    expect((await store.get(user, set, claim.jobId)).status).toBe(
      "interrupted",
    );
  });
  it("reuses frozen retrieval on replay and retry after an edit while new source versions are independently authorized", async () => {
    const request = input(),
      first = await chat.send(user, set, thread, request),
      claim = (await store.claim())!;
    await store.settle(claim, {
      status: "failed",
      result: null,
      errorCode: "provider_rate_limited",
      usage: { ...NOT_SENT_USAGE },
    });
    await updateTextMaterial(db, user, set, material, {
      version: 1,
      body: "新版本只有光合作用资料，不含旧观测站编号。",
    });
    expect(
      (await chat.send(user, set, thread, request)).job.inputSnapshot,
    ).toEqual(claim.snapshot);
    const retried = await chat.retry(user, set, thread, first.turn.id, {
      clientRequestId: randomUUID(),
    });
    expect(retried.job.inputSnapshot).toEqual(claim.snapshot);
    await expect(
      db.tx((q) =>
        new MaterialRetrievalService(db).snapshot(
          q,
          user,
          set,
          [{ materialId: material, version: 1 }],
          request.question,
        ),
      ),
    ).rejects.toMatchObject({ code: "version_conflict" });
  });
  it("rechecks current user/set/version on ready caches; deleted and cross-user sources cannot enter snapshots", async () => {
    const retrieval = new MaterialRetrievalService(db);
    await db.tx((q) =>
      retrieval.snapshot(
        q,
        user,
        set,
        [{ materialId: material, version: 1 }],
        input().question,
      ),
    );
    await expect(
      db.tx((q) =>
        retrieval.snapshot(
          q,
          bob,
          set,
          [{ materialId: material, version: 1 }],
          input().question,
        ),
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await new TrashService(db).change(user, set, {
      clientRequestId: randomUUID(),
      version: 0,
      deleted: true,
    });
    await expect(
      db.tx((q) =>
        retrieval.snapshot(
          q,
          user,
          set,
          [{ materialId: material, version: 1 }],
          input().question,
        ),
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });
  it("revalidates exact original versions at each tool call and gives only frozen passages, not the full source", async () => {
    await chat.send(user, set, thread, input());
    const claim = (await store.claim())!,
      mappings = new LettaMappings(db),
      runtime = await mappings.ensureRuntime(user);
    await mappings.bindAgent(user, runtime.id, "agent-fixture");
    const context = await mappings.ensureConversation(
      user,
      set,
      thread,
      claim.snapshot.sources,
    );
    await mappings.bindConversation(user, context.id, "local-conv-2");
    const s = (await mappings.intent(claim, context.id)).submission,
      execution = new LettaExecutionStore(db);
    await execution.accepted(claim, s.id);
    const tools = new LettaToolGateway(db, claim, s.id);
    const response = await tools.invoke("read-current", "study_material", {
      sourceIds: ["s1"],
    });
    expect(response.ok).toBe(true);
    expect(JSON.stringify(response).length).toBeLessThan(65000);
    expect(JSON.stringify(response)).toContain("雪松-618");
    expect(JSON.stringify(response)).not.toContain(
      "背景说明与中英文混合文本 😀。".repeat(100),
    );
    await db.query("DELETE FROM study_materials WHERE id=$1", [material]);
    expect(
      await tools.invoke("after-delete", "study_material", {
        sourceIds: ["s1"],
      }),
    ).toMatchObject({ ok: false, error: { code: "tool_context_revoked" } });
  });
  it("rejects altered original hashes, off-range anchors, synthetic joins and unknown retrieval metadata", async () => {
    const result = await db.tx((q) =>
        new MaterialRetrievalService(db).snapshot(
          q,
          user,
          set,
          [{ materialId: material, version: 1 }],
          input().question,
        ),
      ),
      source = result.sources[0]!,
      bad = structuredClone(source);
    bad.retrieval!.segments[0]!.originalStart++;
    expect(() => validateRetrievedSource(bad)).toThrow();
    const wrong = structuredClone(source);
    wrong.retrieval!.originalBodySha256 = "a".repeat(64);
    expect(() => validateRetrievalAuthority(wrong, body)).toThrow();
    const extra = structuredClone(source);
    (extra.retrieval as any).hiddenSource = "other";
    expect(() => validateRetrievedSource(extra)).toThrow();
  });
  it("does not let an altered final coordinate bypass the persisted v2 direct-result validator", async () => {
    const direct = new GenerationStore(
        db,
        DEFAULT_GENERATION_POLICY,
        generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
        { retrieval: true },
      ),
      service = new ChatService(db, direct),
      t = (await service.create(user, set, { clientRequestId: randomUUID() }))
        .thread.id;
    await service.send(user, set, t, input());
    const claim = (await direct.claim())!,
      grounding = createPassageGrounding(
        claim.snapshot,
        generationResultSchema(claim.snapshot),
      ),
      id = grounding.sources[0]!.passages.find((p) =>
        p.text.includes("雪松-618"),
      )!.evidenceId;
    const result = validateGenerationOutput(
      grounding.resolve(
        JSON.stringify({
          answer: "雪松-618。",
          citations: [{ evidenceId: id }],
          insufficientEvidence: false,
        }),
      ),
      claim.snapshot,
    );
    if ("citations" in result) result.citations[0]!.start = 0;
    await direct.settle(claim, {
      status: "succeeded",
      result,
      errorCode: null,
      usage: { ...NOT_SENT_USAGE },
    });
    expect(await direct.get(user, set, claim.jobId)).toMatchObject({
      status: "failed",
      result: null,
      errorCode: "invalid_output",
    });
  });
});
it("maps repeated-sentence/emoji evidence to original page 2 and rejects a quote across synthetic joins", async () => {
  const { chunkMaterial } = await import("../src/services/material-chunks.js");
  const id = randomUUID(),
    a = "# Page one\n" + "Shared water observation. 😀\n".repeat(1500),
    b =
      "# Page two\nThe downstream measurement label is Alder-935. " +
      "Another distinct observation near page two. ".repeat(60),
    original = a + "\n\n" + b,
    built = chunkMaterial(id, 1, original, [
      { page: 1, start: 0, end: a.length },
      { page: 2, start: a.length + 2, end: original.length },
    ]);
  const doc = {
      materialId: id,
      studySetId: randomUUID(),
      version: 1,
      title: "Two pages",
      body: original,
      bodySha256: built.bodySha256,
      bodyUtf16Length: original.length,
      sourceFileId: randomUUID(),
      pageProvenance: "original_pdf" as const,
      pages: [
        { page: 1, start: 0, end: a.length },
        { page: 2, start: a.length + 2, end: original.length },
      ],
      chunks: built.chunks,
      indexVersion: "utf16-literal-chunks-v1" as const,
      warnings: built.warnings,
      cached: true,
    },
    r = selectRetrieval([doc], "What is the downstream measurement label?"),
    s = r.sources[0]!;
  validateRetrievalAuthority(s, original);
  const segment = s.retrieval!.segments.find((p) =>
      s.body.slice(p.contextStart, p.contextEnd).includes("Alder-935"),
    )!,
    quote = s.body.slice(segment.contextStart, segment.contextEnd),
    citation = snapshotCitation(s, quote);
  expect(citation.page).toBe(2);
  expect(citation.start).toBeGreaterThan(a.length);
  expect(original.slice(citation.start, citation.end)).toBe(quote);
  expect(() => snapshotCitation(s, "Shared water observation. 😀")).toThrow();
  if (s.retrieval!.segments.length > 1) {
    const join = s.body.slice(
      s.retrieval!.segments[0]!.contextEnd - 20,
      s.retrieval!.segments[1]!.contextStart + 20,
    );
    expect(() => snapshotCitation(s, join)).toThrow();
  }
});
it("fairly bounds all five selected sources and counts overlapping original text once", async () => {
  const { chunkMaterial } = await import("../src/services/material-chunks.js");
  const docs = Array.from({ length: 5 }, (_, i) => {
      const id = randomUUID(),
        body = Array.from(
          { length: 500 },
          (_, j) => `阀门观测 ${i}-${j}，当前实验位置记录不同的编号与状态。\n`,
        ).join(""),
        c = chunkMaterial(id, 1, body);
      return {
        materialId: id,
        studySetId: randomUUID(),
        version: 1,
        title: "阀门 " + i,
        body,
        bodySha256: c.bodySha256,
        bodyUtf16Length: body.length,
        sourceFileId: null,
        pageProvenance: "plain_text" as const,
        pages: [],
        chunks: c.chunks,
        indexVersion: "utf16-literal-chunks-v1" as const,
        warnings: c.warnings,
        cached: true,
      };
    }),
    r = selectRetrieval(docs, "阀门观测状态记录有什么？");
  expect(r.sources).toHaveLength(5);
  expect(r.sources.every((s) => s.retrieval!.segments.length > 0)).toBe(true);
  expect(
    r.sources.reduce((n, s) => n + s.retrieval!.segments.length, 0),
  ).toBeLessThanOrEqual(12);
  expect(
    r.sources.reduce((n, s) => n + Buffer.byteLength(s.body), 0),
  ).toBeLessThanOrEqual(32768);
  for (const [i, s] of r.sources.entries()) {
    expect(s.coverage!.usedCharacters).toBeLessThanOrEqual(
      s.coverage!.originalCharacters,
    );
    validateRetrievalAuthority(s, docs[i]!.body);
  }
});
it("refuses an entirely repetitive non-citable source before any native runtime or model dispatch", async () => {
  const { chunkMaterial } = await import("../src/services/material-chunks.js"),
    { createLettaGenerationProvider } = await import(
      "../src/letta/executor.js"
    );
  const id = randomUUID(),
    body = "Repeat water observation. ".repeat(5000),
    c = chunkMaterial(id, 1, body),
    query = "water observation",
    doc = {
      materialId: id,
      studySetId: randomUUID(),
      version: 1,
      title: "重复资料",
      body,
      bodySha256: c.bodySha256,
      bodyUtf16Length: body.length,
      sourceFileId: null,
      pageProvenance: "plain_text" as const,
      pages: [],
      chunks: c.chunks,
      indexVersion: "utf16-literal-chunks-v1" as const,
      warnings: c.warnings,
      cached: true,
    },
    selected = selectRetrieval([doc], query),
    config = lettaProviderConfig("letta-retrieval-v3");
  expect(selected.sources[0]!.retrieval!.segments).toHaveLength(0);
  let calls = 0;
  const denied = async () => {
      calls++;
      throw Error("must not start");
    },
    provider = createLettaGenerationProvider({
      db: {} as Db,
      store: {} as GenerationStore,
      config,
      manager: { prepare: denied, ensure: denied, stop: denied },
    }),
    outcome = await provider.generate(
      {
        jobId: randomUUID(),
        attemptId: randomUUID(),
        userId: randomUUID(),
        studySetId: doc.studySetId,
        attemptNumber: 1,
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() + 15000).toISOString(),
        providerConfig: config,
        snapshot: {
          schemaVersion: 2,
          promptVersion: "chat-answer-v1",
          config: { question: query, language: "en", history: [] },
          ...selected,
        },
      },
      new AbortController().signal,
    );
  expect(outcome).toMatchObject({
    status: "failed",
    errorCode: "insufficient_evidence",
    usage: { state: "not_sent" },
  });
  expect(calls).toBe(0);
});
