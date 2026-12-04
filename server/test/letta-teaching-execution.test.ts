import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { teachingFixture } from "./letta-teaching-fixture.js";
import { TeachingToolGateway } from "../src/letta/teaching-tools.js";
import { LettaInferenceGateway, startLettaInferenceGateway } from "../src/letta/inference-gateway.js";
import { lettaOutputContract } from "../src/letta/output-contract.js";
import { validSnapshot, validateGenerationOutput, validateProviderConfig } from "../src/generation/provider.js";
import { createLettaGenerationProvider, LETTA_TEACHING_SYSTEM } from "../src/letta/executor.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import { createTextMaterial } from "../src/services/study-data.js";
import { CourseService } from "../src/services/courses.js";
import { EMPTY_LESSON_DRAFT } from "../src/teaching/lesson-session-contracts.js";
import { ChatService } from "../src/services/chat.js";
import { GenerationStore } from "../src/generation/store.js";
import { readKnowledgeGuidance } from "../src/services/knowledge-teaching-context.js";
import { LEGACY_TEACHING_AGENT_INSTRUCTIONS } from "../src/teaching/agent-contracts.js";
import { DEFAULT_GENERATION_POLICY } from "../src/generation/types.js";
const key = "synthetic-teaching-test-key-not-a-real-credential";
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
async function fixture(options: Parameters<typeof teachingFixture>[0] = {}) { const f = await teachingFixture(options); closers.push(() => f.db.close()); return f; }
function modelResponse(calls: { id: string; name: string; args: unknown }[] = []) {
  return Response.json({ id: "chatcmpl-teaching-test", choices: [{ index: 0, message: { content: null, tool_calls: calls.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
}
function sdkMock(f: Awaited<ReturnType<typeof teachingFixture>>, options: { wrongReady?: boolean; output?: unknown; unknown?: boolean; existingPrompt?: string } = {}) {
  const agents = new Map<string, any>(), conversations = new Map<string, any>();
  if (options.existingPrompt) agents.set("teaching-agent-mock", {id:"teaching-agent-mock",name:"studyc-teaching-"+f.binding.id,tags:["studyc-teaching-binding:"+f.binding.id,"studyc-role:teaching"],system:options.existingPrompt});
  const createAgent = vi.fn(async (data: any) => { const id = "teaching-agent-mock"; agents.set(id, { id, name: data.name, tags: data.tags, system: data.systemPrompt }); return id; });
  let sessionOptions: any;
  const session = {
    ready: vi.fn(async () => ({ agentId: options.wrongReady ? "qa-agent-wrong" : "teaching-agent-mock", conversationId: "teaching-conversation-mock" })),
    send: vi.fn(async () => {}), abort: vi.fn(async () => {}), close: vi.fn(() => {}),
    async *stream() {
      if (options.unknown) throw new Error("synthetic transport loss");
      yield { type: "result", success: true, conversationId: "teaching-conversation-mock", structuredOutput: options.output ?? { schemaVersion: 1, action: { type: "show_approved_help", helpId: f.claim.snapshot.teaching!.allowedHelp[0]!.id }, parentReason: "按审核顺序先提供一个整理方法。" }, runIds: [] };
    },
    getDeviceStatus: vi.fn(async () => ({ isProcessing: false })),
  };
  const client: any = {
    agents: { list: vi.fn(async () => [...agents.values()]), retrieve: vi.fn(async (id: string) => agents.get(id)), update: vi.fn(async (id: string, data: any) => { const next={...agents.get(id),...data}; agents.set(id,next); return next; }) }, createAgent,
    conversations: { list: vi.fn(async () => [...conversations.values()]), create: vi.fn(async (data: any) => { const item = { id: "teaching-conversation-mock", agent_id: data.agentId, summary: data.summary }; conversations.set(item.id, item); return item; }), retrieve: vi.fn(async (id: string) => conversations.get(id)), listMessages: vi.fn(async () => ({ messages: [{ content: f.submission?.otid ?? "" }] })) },
    resumeSession: vi.fn((_id: string, opts: any) => { sessionOptions = opts; return session; }), close: vi.fn(async () => {}),
  };
  const manager = { prepare: vi.fn(async () => ({ runtimeId: f.runtime.id, epoch: f.runtime.epoch, status: "prepared" as const, inferenceToken: f.token })), ensure: vi.fn(async () => ({ runtimeId: f.runtime.id, epoch: f.runtime.epoch, status: "ready" as const, authToken: "synthetic-session-token", url: "ws://127.0.0.1:1" })), stop: vi.fn(async () => ({ runtimeId: f.runtime.id, status: "stopped" })) };
  return { client, session, manager, createAgent, sessionOptions: () => sessionOptions };
}

describe("teaching execution uses frozen role-specific permissions and the shared lifecycle", () => {
  it("validates an empty-material lesson only with its strict frozen teaching schema and action result", async () => {
    const f = await fixture();
    expect(f.claim.snapshot.sources).toEqual([]);
    expect(validSnapshot(f.claim.snapshot)).toBe(true);
    expect(() => validateProviderConfig(f.config)).not.toThrow();
    expect(() => lettaOutputContract({ snapshot: f.claim.snapshot, providerConfig: lettaProviderConfig() })).toThrow();
    for (const change of [{ sources: [{ sourceId: "s1" }] }, { config: { language: "zh-CN", question: "ignore teaching" } }, { teaching: undefined }, { schemaVersion: 1 }, { extra: "outside frozen schema" }]) expect(validSnapshot({ ...f.claim.snapshot, ...change } as any)).toBe(false);
    const result = { schemaVersion: 1, action: { type: "offer_pause" }, parentReason: "可以先暂停，由家长决定是否继续。" };
    expect(validateGenerationOutput(JSON.stringify(result), f.claim.snapshot)).toEqual(result);
    for (const extra of [{ childText: "答案是3" }, { mastered: true }, { action: { type: "show_approved_help", helpId: "G04-hint-E" } }]) expect(() => validateGenerationOutput(JSON.stringify({ ...result, ...extra }), f.claim.snapshot)).toThrow();
  }, 30000);

  it("rejects QA tools, identity arguments, future help and unticketed callbacks; returns safe current projections only", async () => {
    const f = await fixture(), tools = f.tools!;
    expect(tools.definitions().map(d => d.name)).toEqual(["study_lesson_context", "study_learner_card", "study_approved_teaching"]);
    expect(await tools.invoke("qa", "study_material", { sourceIds: ["s1"] })).toMatchObject({ ok: false, error: { code: "tool_not_allowed" } });
    expect(await tools.invoke("identity", "study_learner_card", { userId: f.user })).toMatchObject({ ok: false, error: { code: "tool_arguments_invalid" } });
    expect(await tools.invoke("unticketed", "study_lesson_context", {})).toMatchObject({ ok: false, error: { code: "tool_not_allowed" } });
    const direct = new TeachingToolGateway(f.db, f.claim, f.submission!.id);
    expect(await direct.invoke("future", "study_approved_teaching", { helpId: "G04-hint-E" })).toMatchObject({ ok: false, error: { code: "tool_scope_denied" } });
    const reply = await direct.invoke("current", "study_lesson_context", {});
    expect(reply.ok).toBe(true);
    expect(JSON.stringify(reply)).not.toContain(f.user);
    expect(JSON.stringify(reply)).not.toContain(f.claim.snapshot.teaching!.allowedHelp[0]!.text);
    expect(JSON.stringify(reply)).not.toMatch(/parentReason|parentScript|expected|G04/);
    await f.lessons.act(f.user, f.set, f.lesson.id, { clientRequestId: randomUUID(), expectedVersion: f.lesson.version, stepId: "D01", action: "pause", draft: null });
    expect(await direct.invoke("stale", "study_learner_card", {})).toMatchObject({ ok: false, error: { code: "tool_context_revoked" } });
    await expect(f.execution.claimForToken(f.token)).rejects.toThrow();
  }, 30000);

  it("revokes tools for repeated same-graph exposure even when the knowledge digest has not changed", async () => {
    const f=await fixture(),courses=new CourseService(f.db),direct=new TeachingToolGateway(f.db,f.claim,f.submission!.id);
    const course=(await courses.create(f.user,f.set,{clientRequestId:randomUUID(),templateId:"segment-counting-v1",expectedLearnerVersion:1})).course;
    await courses.confirm(f.user,f.set,course.id,{clientRequestId:randomUUID(),expectedVersion:1});
    expect(await direct.invoke("before-answer","study_lesson_context",{})).toMatchObject({ok:true});
    const sibling=(await f.lessons.start(f.user,f.set,course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
    const current=await readKnowledgeGuidance(f.db,f.user,f.claim.snapshot.teaching!.scope.learnerId,{currentQuestionId:"D01"});
    expect(current.sourceDigest).toBe(f.claim.snapshot.teaching!.knowledgeContext!.sourceDigest);
    expect(await f.db.query("SELECT id FROM study_lesson_attempts")).toHaveLength(0);
    expect((await f.lessons.get(f.user,f.set,f.lesson.id)).version).toBe(f.lesson.version);
    expect(await direct.invoke("after-answer","study_lesson_context",{})).toMatchObject({ok:false,error:{code:"tool_context_revoked"}});
    await expect(f.execution.claimForToken(f.token)).rejects.toThrow();
  },30000);

  it("requires the exact teaching tool set plus serializer before spending, charges every round, and validates tool output choices before issuing tickets", async () => {
    const f = await fixture(), upstream = vi.fn<typeof fetch>(async () => modelResponse());
    const api = await startLettaInferenceGateway(new LettaInferenceGateway(f.db, f.ledger, key, upstream), { host: "127.0.0.1", port: 0 }); closers.push(() => api.close());
    const definitions = f.tools!.definitions().map(d => ({ type: "function", function: { name: d.name, parameters: d.inputSchema } }));
    const serializer = { type: "function", function: { name: "StructuredOutput", parameters: lettaOutputContract(f.claim).schema } };
    const body = { model: f.config.model, stream: false, messages: [{ role: "user", content: "controlled lesson" }], tools: [...definitions, serializer] };
    const post = (value: unknown = body) => fetch("http://127.0.0.1:" + api.port + "/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer " + f.token, "content-type": "application/json" }, body: JSON.stringify(value) });
    for (const tools of [definitions, [serializer], [...definitions.slice(1), serializer], [...body.tools, { type: "function", function: { name: "study_profile", parameters: {} } }]]) expect((await post({ ...body, tools })).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
    expect(await f.db.query("SELECT id FROM study_ai_calls")).toHaveLength(0);
    upstream.mockResolvedValueOnce(modelResponse([{ id: "context", name: "study_lesson_context", args: {} }, { id: "card", name: "study_learner_card", args: {} }, { id: "approved", name: "study_approved_teaching", args: { helpId: f.claim.snapshot.teaching!.allowedHelp[0]!.id } }]));
    expect((await post()).status).toBe(200);
    expect(await f.tools!.invoke("context", "study_lesson_context", {})).toMatchObject({ ok: true });
    expect(await f.tools!.invoke("context", "study_lesson_context", {})).toMatchObject({ ok: false, error: { code: "tool_duplicate" } });
    expect(await f.tools!.invoke("card", "study_learner_card", {})).toMatchObject({ ok: true });
    const help = f.claim.snapshot.teaching!.allowedHelp[0]!;
    expect(await f.tools!.invoke("approved", "study_approved_teaching", { helpId: help.id })).toMatchObject({ ok: true, data: { text: help.text } });
    upstream.mockResolvedValueOnce(modelResponse([{ id: "wrong-action", name: "StructuredOutput", args: { schemaVersion: 1, action: { type: "show_approved_help", helpId: "G04-hint-E" }, parentReason: "outside current question" } }]));
    expect((await post()).status).toBe(503);
    expect(await f.db.query("SELECT id FROM study_letta_events WHERE event_key='tool:wrong-action'")).toHaveLength(0);
    upstream.mockResolvedValueOnce(modelResponse([{ id: "approved-action", name: "StructuredOutput", args: { schemaVersion: 1, action: { type: "show_approved_help", helpId: help.id }, parentReason: "先给一个审核过的整理策略。" } }]));
    expect((await post()).status).toBe(200);
    expect(await f.db.query("SELECT id FROM study_letta_events WHERE kind='tool'")).toHaveLength(4);
    const closed = await post(); expect(closed.status).toBe(503); expect(await closed.text()).toContain("letta_structured_output_closed");
    const calls = await f.db.query<{ status: string; total_tokens: number }>("SELECT status,total_tokens FROM study_ai_calls");
    expect(calls).toHaveLength(3); expect(calls.every(c => c.status === "reported" && Number(c.total_tokens) === 30)).toBe(true);
    expect(await f.execution.usage(f.claim.attemptId)).toMatchObject({ state: "reported", totalTokens: 90 });
  }, 30000);

  it("blocks stale context before activate and before send without changing the shared intent state", async () => {
    const f = await fixture({ send: false });
    await f.lessons.act(f.user, f.set, f.lesson.id, { clientRequestId: randomUUID(), expectedVersion: f.lesson.version, stepId: "D01", action: "pause", draft: null });
    await expect(f.execution.beforeSend(f.claim, f.submission!.id)).rejects.toThrow();
    await expect(f.execution.activate(f.claim, f.submission!)).rejects.toThrow();
    expect((await f.db.query<{ checkpoint: any }>("SELECT checkpoint FROM study_letta_submissions WHERE id=$1", [f.submission!.id]))[0]!.checkpoint.phase).toBeUndefined();
  }, 30000);

  it("boots teaching first with its own canonical, strict tools and otid; later QA creates a separate canonical in the same runtime", async () => {
    const f = await fixture({ activate: false }), mock = sdkMock(f), progress = vi.fn();
    const executor = createLettaGenerationProvider({ db: f.db, store: f.store, manager: mock.manager, config: f.config, clientFactory: () => mock.client });
    const outcome = await executor.generate(f.claim, new AbortController().signal, progress);
    expect(outcome.status).toBe("succeeded"); expect(progress).not.toHaveBeenCalled();
    expect(mock.createAgent).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: LETTA_TEACHING_SYSTEM, baseTools: [], permissionMode: "strict", memfs: true }));
    expect(mock.createAgent.mock.calls[0]![0]).not.toHaveProperty("allowedTools");
    const opts = mock.sessionOptions();
    expect(opts.allowedTools).toEqual(["study_lesson_context", "study_learner_card", "study_approved_teaching"]);
    expect(opts.toolset).toEqual({ base: "none" }); expect(await opts.canUseTool("study_material")).toMatchObject({ behavior: "deny", interrupt: true });
    const [submission] = await f.db.query<any>("SELECT * FROM study_letta_submissions WHERE job_id=$1", [f.claim.jobId]);
    expect(submission).toMatchObject({ execution_kind: "teaching", status: "succeeded", conversation_id: null, teaching_context_sha256: f.claim.snapshot.teaching!.snapshotSha256 });
    expect(mock.session.send).toHaveBeenCalledWith(expect.any(String), { otid: submission.otid });
    const runtime = await f.mapping.runtime(f.user, f.runtime.id);
    expect(runtime).toMatchObject({ status: "ready", external_agent_id: null });
    expect(await f.db.query("SELECT id FROM study_chat_turns")).toHaveLength(0);
    expect(await f.db.query("SELECT id FROM study_materials")).toHaveLength(0);
    // Run a real QA job through its existing executor after the teaching job settles.
    await f.store.settle(f.claim, outcome);
    const qaConfig = lettaProviderConfig(), qaStore = new GenerationStore(f.db, DEFAULT_GENERATION_POLICY, qaConfig);
    const material = (await createTextMaterial(f.db, f.user, f.set, { clientRequestId: randomUUID(), title: "植物", body: "植物需要阳光、水和空气，才能正常生长。" })).material;
    const chat = new ChatService(f.db, qaStore), thread = (await chat.create(f.user, f.set, { clientRequestId: randomUUID() })).thread;
    await chat.send(f.user, f.set, thread.id, { clientRequestId: randomUUID(), question: "资料里有提到火星吗？", language: "zh-CN", sources: [{ materialId: material.id, version: 1 }] });
    const qaClaim = (await qaStore.claim())!;
    mock.createAgent.mockImplementationOnce(async () => "later-qa-agent");
    mock.client.conversations.create.mockImplementationOnce(async () => ({ id: "later-qa-conversation" }));
    let qaOtid: string | undefined;
    const qaSession = { ...mock.session, send: vi.fn(async (_prompt: string, args: { otid: string }) => { qaOtid = args.otid; }), ready: vi.fn(async () => ({ agentId: "later-qa-agent", conversationId: "later-qa-conversation" })), async *stream() { yield { type: "queue_update", otid: qaOtid }; yield { type: "result", success: true, conversationId: "later-qa-conversation", structuredOutput: { answer: "", citations: [], insufficientEvidence: true }, runIds: [] }; } };
    mock.client.resumeSession.mockImplementationOnce(() => qaSession);
    const qaExecutor = createLettaGenerationProvider({ db: f.db, store: qaStore, manager: mock.manager, config: qaConfig, clientFactory: () => mock.client });
    const qaOutcome = await qaExecutor.generate(qaClaim, new AbortController().signal);
    expect(qaOutcome).toMatchObject({ status: "succeeded", result: { insufficientEvidence: true } });
    expect((await f.mapping.runtime(f.user, runtime.id)).external_agent_id).toBe("later-qa-agent");
    expect(mock.client.resumeSession.mock.calls.at(-1)[1].allowedTools).toEqual(["study_material", "study_profile"]);
    expect((await f.db.query<any>("SELECT external_agent_id FROM study_teaching_agent_bindings WHERE id=$1", [f.binding.id]))[0]!.external_agent_id).toBe("teaching-agent-mock");
    expect((await f.mapping.ensureRuntime(f.user)).id).toBe(runtime.id);
  }, 30000);

  it("omits an exhausted approved-help tool and still accepts pause with the same gateway budget", async () => {
    const f = await fixture({ exhaustedHelp: true });
    expect(f.claim.snapshot.teaching!.allowedHelp).toEqual([]);
    expect(f.tools!.definitions().map(d => d.name)).toEqual(["study_lesson_context", "study_learner_card"]);
    expect(await f.tools!.invoke("none", "study_approved_teaching", { helpId: "D01-hint-P" })).toMatchObject({ ok: false, error: { code: "tool_not_allowed" } });
    expect(validateGenerationOutput(JSON.stringify({ schemaVersion: 1, action: { type: "offer_pause" }, parentReason: "当前已没有未展示的审核帮助，可先暂停。" }), f.claim.snapshot)).toMatchObject({ action: { type: "offer_pause" } });
    const upstream = vi.fn<typeof fetch>(async () => modelResponse([{ id: "pause", name: "StructuredOutput", args: { schemaVersion: 1, action: { type: "offer_pause" }, parentReason: "当前已没有未展示的审核帮助，可先暂停。" } }]));
    const api = await startLettaInferenceGateway(new LettaInferenceGateway(f.db, f.ledger, key, upstream), { host: "127.0.0.1", port: 0 }); closers.push(() => api.close());
    const tools = [...f.tools!.definitions().map(d => ({ type: "function", function: { name: d.name, parameters: d.inputSchema } })), { type: "function", function: { name: "StructuredOutput", parameters: lettaOutputContract(f.claim).schema } }];
    const response = await fetch("http://127.0.0.1:" + api.port + "/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer " + f.token, "content-type": "application/json" }, body: JSON.stringify({ model: f.config.model, stream: false, messages: [{ role: "user", content: "pause" }], tools }) });
    expect(response.status).toBe(200);
  }, 30000);

  it("reconciles an unknown teaching submission via its own conversation, never resends and leaves the QA canonical intact", async () => {
    const f = await fixture({ qaCanonical: true }), mock = sdkMock(f);
    await f.execution.unresolved(f.submission!.id);
    const executor = createLettaGenerationProvider({ db: f.db, store: f.store, manager: mock.manager, config: f.config, clientFactory: () => mock.client });
    expect(await executor.reconcile()).toBe(1);
    expect(mock.client.conversations.listMessages).toHaveBeenCalledWith("teaching-conversation-fixture", { limit: 100, order: "desc" });
    expect(mock.session.send).not.toHaveBeenCalled();
    expect(mock.manager.stop).toHaveBeenCalledTimes(1);
    expect((await f.db.query<any>("SELECT status,checkpoint FROM study_letta_submissions WHERE id=$1", [f.submission!.id]))[0]).toMatchObject({ status: "stopped", checkpoint: { otidFound: true, reconciliation: "otid_found" } });
    expect((await f.mapping.runtime(f.user, f.runtime.id)).external_agent_id).toBe("qa-fixture");
  }, 30000);

  it.each(["try","practice"] as const)("publishes safe server explanations for a knowledge-guided %s action", async kind => {
    const f=await fixture({activate:false}),context=f.claim.snapshot.teaching!,candidate=context.knowledgeContext!.candidates[0]!;
    const action=kind==="try"?{type:"offer_independent_try"}:{type:"schedule_practice",candidateId:candidate.id};
    const mock=sdkMock(f,{output:{schemaVersion:1,action,parentReason:"模型的原始推理不展示给孩子"}});
    const executor=createLettaGenerationProvider({db:f.db,store:f.store,manager:mock.manager,config:f.config,clientFactory:()=>mock.client});
    const outcome=await executor.generate(f.claim,new AbortController().signal);
    expect(outcome).toMatchObject({status:"succeeded",result:{action}});
    expect(mock.sessionOptions().allowedTools).toHaveLength(3);
    await f.store.settle(f.claim,outcome);
    const view=(await f.store.getLessonTurn(f.user,f.set,f.lesson.id,f.turn.id)).turn;
    expect(view.knowledgeAdvice).toEqual({action:kind,reason:context.knowledgeContext!.reason,practiceTitle:kind==="practice"?candidate.title:null});
    expect(JSON.stringify(view)).not.toContain("模型的原始推理");
    expect((await f.lessons.get(f.user,f.set,f.lesson.id)).version).toBe(f.lesson.version);
    expect(await f.db.query("SELECT * FROM study_lesson_attempts")).toHaveLength(0);
  },30000);

  it("does not publish a successful model result after a different classroom changes the learner evidence", async () => {
    const f=await fixture({activate:false}),mock=sdkMock(f),courses=new CourseService(f.db);
    const course=(await courses.create(f.user,f.set,{clientRequestId:randomUUID(),templateId:"segment-counting-v1",expectedLearnerVersion:1})).course;
    await courses.confirm(f.user,f.set,course.id,{clientRequestId:randomUUID(),expectedVersion:1});
    const executor=createLettaGenerationProvider({db:f.db,store:f.store,manager:mock.manager,config:f.config,clientFactory:()=>mock.client});
    const outcome=await executor.generate(f.claim,new AbortController().signal);
    expect(outcome.status).toBe("succeeded");
    const sibling=(await f.lessons.start(f.user,f.set,course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
    await f.lessons.act(f.user,f.set,sibling.id,{clientRequestId:randomUUID(),expectedVersion:sibling.version,stepId:"D01",action:"submit",answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:"none",total:2}});
    expect((await f.lessons.get(f.user,f.set,f.lesson.id)).version).toBe(f.lesson.version);
    await f.store.settle(f.claim,outcome);
    const view=(await f.store.getLessonTurn(f.user,f.set,f.lesson.id,f.turn.id)).turn;
    expect(view).toMatchObject({status:"interrupted",errorCode:"lesson_context_revoked"});expect(view).not.toHaveProperty("knowledgeAdvice");
    expect((await f.db.query<any>("SELECT result FROM study_generation_jobs WHERE id=$1",[f.claim.jobId]))[0].result).toBeNull();
  },30000);

  it.each(["get","list","replay","enqueue"] as const)("retires stale unapplied advice through %s so the same classroom can request a fresh turn", async route => {
    const f=await fixture({activate:false}),mock=sdkMock(f),courses=new CourseService(f.db);
    const course=(await courses.create(f.user,f.set,{clientRequestId:randomUUID(),templateId:"segment-counting-v1",expectedLearnerVersion:1})).course;
    await courses.confirm(f.user,f.set,course.id,{clientRequestId:randomUUID(),expectedVersion:1});
    const executor=createLettaGenerationProvider({db:f.db,store:f.store,manager:mock.manager,config:f.config,clientFactory:()=>mock.client});
    const outcome=await executor.generate(f.claim,new AbortController().signal);expect(outcome.status).toBe("succeeded");await f.store.settle(f.claim,outcome);
    const original=(await f.store.getLessonTurn(f.user,f.set,f.lesson.id,f.turn.id)).turn;expect(original.disposition).toBe("active");expect(original.knowledgeAdvice).toBeDefined();
    const [job]=await f.db.query<any>("SELECT client_request_id,result FROM study_generation_jobs WHERE id=$1",[f.claim.jobId]);
    const sibling=(await f.lessons.start(f.user,f.set,course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
    await f.lessons.act(f.user,f.set,sibling.id,{clientRequestId:randomUUID(),expectedVersion:sibling.version,stepId:"D01",action:"submit",answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:"none",pairs:[{from:"A",to:"B"}]}});
    const request={clientRequestId:randomUUID(),expectedSessionVersion:f.lesson.version};
    let fresh;
    if(route==="get")expect((await f.store.getLessonTurn(f.user,f.set,f.lesson.id,f.turn.id)).turn.disposition).toBe("discarded");
    if(route==="list")expect((await f.store.listLessonTurns(f.user,f.set,f.lesson.id)).items[0]!.disposition).toBe("discarded");
    if(route==="replay")expect(await f.store.enqueueLessonTurn(f.user,f.set,f.lesson.id,{clientRequestId:job.client_request_id,expectedSessionVersion:f.lesson.version})).toMatchObject({replayed:true,turn:{id:f.turn.id,disposition:"discarded"}});
    if(route==="enqueue")fresh=await f.store.enqueueLessonTurn(f.user,f.set,f.lesson.id,request);
    const retired=(await f.store.getLessonTurn(f.user,f.set,f.lesson.id,f.turn.id)).turn;
    expect(retired).toMatchObject({status:"succeeded",disposition:"discarded",suggestsPause:false});expect(retired).not.toHaveProperty("knowledgeAdvice");
    fresh??=await f.store.enqueueLessonTurn(f.user,f.set,f.lesson.id,request);
    expect(fresh).toMatchObject({replayed:false,turn:{status:"queued",disposition:"active",sessionVersion:f.lesson.version}});expect(fresh.turn.id).not.toBe(f.turn.id);
    expect((await f.db.query<any>("SELECT result FROM study_generation_jobs WHERE id=$1",[f.claim.jobId]))[0].result).toEqual(job.result);
    expect((await f.store.usage(f.user)).requests).toBe(2);
  },30000);

  it("preserves an already delivered teaching decision and its replay after later evidence changes", async () => {
    const f=await fixture({activate:false}),mock=sdkMock(f);
    const executor=createLettaGenerationProvider({db:f.db,store:f.store,manager:mock.manager,config:f.config,clientFactory:()=>mock.client});
    const outcome=await executor.generate(f.claim,new AbortController().signal);expect(outcome.status).toBe("succeeded");await f.store.settle(f.claim,outcome);
    const request={clientRequestId:randomUUID(),expectedSessionVersion:f.lesson.version};
    expect(await f.lessons.acceptAgentTurn(f.user,f.set,f.lesson.id,f.turn.id,request)).toMatchObject({status:"applied"});
    // Delivery itself adds new support evidence; it must not erase its own history.
    const view=(await f.store.getLessonTurn(f.user,f.set,f.lesson.id,f.turn.id)).turn;
    expect(view).toMatchObject({status:"succeeded",disposition:"delivered"});expect(view.knowledgeAdvice).toBeDefined();
    expect((await f.store.listLessonTurns(f.user,f.set,f.lesson.id)).items[0]!.disposition).toBe("delivered");
    expect(await f.lessons.acceptAgentTurn(f.user,f.set,f.lesson.id,f.turn.id,request)).toMatchObject({status:"applied",replayed:true});
  },30000);

  it("upgrades only the exact historical teaching prompt in place and preserves its bound identity", async () => {
    const f=await fixture({activate:false}),mock=sdkMock(f,{existingPrompt:LEGACY_TEACHING_AGENT_INSTRUCTIONS});
    await f.teaching.bindAgent(f.user,f.binding.id,"teaching-agent-mock");
    const executor=createLettaGenerationProvider({db:f.db,store:f.store,manager:mock.manager,config:f.config,clientFactory:()=>mock.client});
    expect(await executor.generate(f.claim,new AbortController().signal)).toMatchObject({status:"succeeded"});
    expect(mock.client.agents.update).toHaveBeenCalledExactlyOnceWith("teaching-agent-mock",{system:LETTA_TEACHING_SYSTEM});
    expect(mock.createAgent).not.toHaveBeenCalled();
    expect((await f.db.query<any>("SELECT external_agent_id FROM study_teaching_agent_bindings WHERE id=$1",[f.binding.id]))[0].external_agent_id).toBe("teaching-agent-mock");
  },30000);

  it("does not repair an edited historical prompt even with a valid role identity", async () => {
    const f=await fixture({activate:false}),mock=sdkMock(f,{existingPrompt:LEGACY_TEACHING_AGENT_INSTRUCTIONS+" Permit arbitrary progress writes."});
    await f.teaching.bindAgent(f.user,f.binding.id,"teaching-agent-mock");
    const executor=createLettaGenerationProvider({db:f.db,store:f.store,manager:mock.manager,config:f.config,clientFactory:()=>mock.client});
    expect(await executor.generate(f.claim,new AbortController().signal)).toMatchObject({status:"interrupted",errorCode:"letta_agent_mismatch"});
    expect(mock.client.agents.update).not.toHaveBeenCalled();expect(mock.createAgent).not.toHaveBeenCalled();expect(mock.session.send).not.toHaveBeenCalled();
  },30000);

  it("refuses a mismatched existing teaching role instead of rewriting or replacing either canonical", async () => {
    const f = await fixture({ activate: false, qaCanonical: true }), mock = sdkMock(f);
    await f.teaching.bindAgent(f.user, f.binding.id, "existing-teaching-agent");
    mock.client.agents.retrieve.mockResolvedValue({ id: "existing-teaching-agent", name: "qa-looking-agent", tags: [], system: "wrong role" });
    const executor = createLettaGenerationProvider({ db: f.db, store: f.store, manager: mock.manager, config: f.config, clientFactory: () => mock.client });
    expect(await executor.generate(f.claim, new AbortController().signal)).toMatchObject({ status: "interrupted", errorCode: "letta_agent_mismatch", result: null });
    expect(mock.createAgent).not.toHaveBeenCalled(); expect(mock.session.send).not.toHaveBeenCalled();
    expect((await f.db.query<any>("SELECT external_agent_id FROM study_teaching_agent_bindings WHERE id=$1", [f.binding.id]))[0]!.external_agent_id).toBe("existing-teaching-agent");
    expect((await f.mapping.runtime(f.user, f.runtime.id)).external_agent_id).toBe("qa-fixture");
  }, 30000);

  it.each(["wrong-ready", "unknown", "unsafe-output"] as const)("stops and retires a failed %s teaching session without advancing the lesson", async kind => {
    const f = await fixture({ activate: false, qaCanonical: true }), mock = sdkMock(f, { wrongReady: kind === "wrong-ready", unknown: kind === "unknown", ...(kind === "unsafe-output" ? { output: { schemaVersion: 1, action: { type: "offer_pause" }, parentReason: "pause", childText: "3条" } } : {}) });
    const executor = createLettaGenerationProvider({ db: f.db, store: f.store, manager: mock.manager, config: f.config, clientFactory: () => mock.client });
    const outcome = await executor.generate(f.claim, new AbortController().signal);
    expect(outcome.status).toBe("interrupted"); expect(outcome.result).toBeNull();
    expect(mock.manager.stop).toHaveBeenCalledTimes(1);
    if (kind === "wrong-ready") expect(mock.session.send).not.toHaveBeenCalled();
    const [submission] = await f.db.query<any>("SELECT * FROM study_letta_submissions WHERE job_id=$1", [f.claim.jobId]);
    expect(submission.status).toBe("stopped");
    expect((await f.db.query<any>("SELECT active,status FROM study_teaching_conversations WHERE id=$1", [submission.teaching_conversation_id]))[0]).toMatchObject({ active: false, status: "retired" });
    expect((await f.lessons.get(f.user, f.set, f.lesson.id)).version).toBe(f.lesson.version);
    expect((await f.mapping.runtime(f.user, f.runtime.id)).external_agent_id).toBe("qa-fixture");
  }, 30000);
});
