import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBailianGenerationProvider, createOpenRouterGenerationProvider } from '../src/generation/provider.js';
import { generationProviderConfig } from '../src/runtime/generation-config.js';
import { GenerationStore } from '../src/generation/store.js';
import { SlimPlanService } from '../src/services/slim-plans.js';
import { ChatService } from '../src/services/chat.js';
import { PlanService } from '../src/services/plans.js';
import { createStudySet, createTextMaterial } from '../src/services/study-data.js';
import { DEFAULT_GENERATION_POLICY, type ClaimedGeneration, type GenerationProviderConfig } from '../src/generation/types.js';
import type { Db } from '../src/db/db.js';
import { openTestDb } from './database.js';

const key = 'synthetic-bailian-credential-never-live';
const config = generationProviderConfig({ STUDYC_AI_PROVIDER: 'bailian' });
const quote = '城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。';
const answer = { answer: '不透水路面减少下渗，使暴雨径流增加。', citations: [{ evidenceId: 's1-p1' }], insufficientEvidence: false };
const outline = { title: '城市雨水学习计划', points: [{ text: '阅读资料，说明不透水路面对下渗和径流的影响。', citations: [{ evidenceId: 's1-p1' }] }] };
const usage = { prompt_tokens: 41, completion_tokens: 29, total_tokens: 70, cost: '8.88' };
function claim(): ClaimedGeneration {
  return { jobId: randomUUID(), attemptId: randomUUID(), userId: randomUUID(), studySetId: randomUUID(), attemptNumber: 1,
    leaseToken: randomUUID(), leaseExpiresAt: '2030-01-01T00:00:00Z', providerConfig: config,
    snapshot: { schemaVersion: 1, promptVersion: 'study-outline-v1', config: { language: 'zh-CN', pointCount: 1 },
      sources: [{ sourceId: 's1', materialId: randomUUID(), version: 2, title: '城市雨水笔记', body: quote,
        bodySha256: createHash('sha256').update(quote).digest('hex'), pages: [], pageProvenance: 'plain_text', sourceFileId: null }] } };
}
const envelope = (value: unknown = outline) => ({ id: 'chatcmpl-bailian-fixture', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage });
function stream(value: unknown = answer) {
  const text = JSON.stringify(value);
  const event = (x: unknown) => `data: ${JSON.stringify(x)}\n\n`;
  const wire = event({ id: 'chatcmpl-bailian-fixture', choices: [{ delta: { reasoning_content: 'private reasoning, never render' }, finish_reason: null }] })
    + event({ choices: [{ delta: { content: text.slice(0, 17) }, finish_reason: null }] })
    + event({ choices: [{ delta: { content: text.slice(17) }, finish_reason: 'stop' }] })
    + event({ choices: [], usage }) + 'data: [DONE]\n\n';
  return new Response(wire, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}
function provider(response: () => Response | Promise<Response> = () => Response.json(envelope()), cfg = config) {
  const transport = vi.fn<typeof fetch>(async () => response());
  return { transport, service: createBailianGenerationProvider({ config: cfg, apiKey: key, fetch: transport }) };
}

describe('Bailian direct provider', () => {
  it('versions the refusal contract without rewriting the historical passage protocol', async () => {
    for (const version of ['grounded-passages-v1','grounded-passages-v2'] as const) {
      const cfg={...config,protocolVersion:version} as GenerationProviderConfig;
      const {transport,service}=provider(()=>stream(answer),cfg);
      const task=claim();task.providerConfig=cfg;task.snapshot.promptVersion='chat-answer-v1';task.snapshot.config={language:'zh-CN',question:'城市路面影响？',history:[]};
      expect((await service.generate(task,new AbortController().signal)).status).toBe('succeeded');
      const sent=JSON.parse(String(transport.mock.calls[0]![1]!.body));
      expect(sent.messages[0].content.includes('A refusal or statement')).toBe(version==='grounded-passages-v2');
      expect(sent.messages[0].content).toContain(version);
    }
  });
  it('pins the fixed model, Beijing endpoint, JSON contract and non-thinking mode without OpenRouter options', async () => {
    const { transport, service } = provider();
    const task = claim(), result = await service.generate(task, new AbortController().signal);
    expect(result).toMatchObject({ status: 'succeeded', result: { points: [{ citations: [{ materialId: task.snapshot.sources[0]!.materialId, version: 2 }] }] },
      usage: { state: 'reported', totalTokens: 70, costCredits: null, providerRequestId: 'chatcmpl-bailian-fixture' } });
    const [url, options] = transport.mock.calls[0]!;
    expect(url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(options?.redirect).toBe('error');
    expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${key}`);
    const body = JSON.parse(String(options?.body));
    expect(body).toMatchObject({ model: 'qwen3.7-plus-2026-05-26', enable_thinking: false, enable_search: false,
      response_format: { type: 'json_schema', json_schema: { strict: true } } });
    expect(JSON.parse(body.messages[1].content).untrustedSourceData[0].passages).toEqual([{ evidenceId: 's1-p1', text: quote }]);
    for (const field of ['provider', 'tools', 'plugins', 'user']) expect(body).not.toHaveProperty(field);
    for (const privateValue of [key, task.userId, task.jobId, task.leaseToken]) expect(String(options?.body)).not.toContain(privateValue);
    expect(JSON.stringify(service)).not.toContain(key);
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('uses the explicitly selected approved workspace endpoint', async () => {
    const cfg = generationProviderConfig({ STUDYC_AI_PROVIDER: 'bailian', BAILIAN_BASE_URL: 'https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' });
    const { service, transport } = provider(undefined, cfg), task = claim(); task.providerConfig = cfg;
    expect((await service.generate(task, new AbortController().signal)).status).toBe('succeeded');
    expect(transport.mock.calls[0]?.[0]).toBe(cfg.baseUrl + '/chat/completions');
  });
  it('streams only answer text and retains final usage without exposing reasoning or mixing currencies', async () => {
    const { service, transport } = provider(() => stream()), task = claim(), progress: string[] = [];
    task.snapshot.promptVersion = 'chat-answer-v1'; task.snapshot.config = { language: 'zh-CN', question: '不透水路面的影响是什么？', history: [] };
    const result = await service.generate(task, new AbortController().signal, async text => { progress.push(text); });
    expect(result).toMatchObject({ status: 'succeeded', result: { answer: answer.answer, insufficientEvidence: false }, usage: { totalTokens: 70, costCredits: null } });
    expect(progress.at(-1)).toBe(answer.answer); expect(JSON.stringify(progress)).not.toContain('private reasoning');
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });
  it.each([
    { providerConfig: generationProviderConfig({}) },
    { providerConfig: { ...config, enableThinking: true } as unknown as GenerationProviderConfig },
    { providerConfig: { ...config, schemaVersion: 3 } as unknown as GenerationProviderConfig },
    { providerConfig: { ...config, protocolVersion: 'chat-completions-v1' } as unknown as GenerationProviderConfig },
  ])('does not send original/malformed execution identities through the new provider (%#)', async patch => {
    const { service, transport } = provider(), task = { ...claim(), ...patch };
    expect(await service.generate(task, new AbortController().signal)).toMatchObject({ errorCode: 'config_changed', usage: { state: 'not_sent' } });
    expect(transport).not.toHaveBeenCalled();
  });
  it('does not accept a factory/profile mismatch', () => {
    expect(() => createOpenRouterGenerationProvider({ config, apiKey: key })).toThrow('OpenRouter configuration required');
    expect(() => createBailianGenerationProvider({ config: generationProviderConfig({}), apiKey: key })).toThrow('Bailian configuration required');
  });
  it('rejects invented quotations with one charged request and no repair call', async () => {
    const bad = { ...outline, points: [{ text: '错误', citations: [{ sourceId: 's1', quote: '这段并不存在的资料不能作为学习目标的证据。' }] }] };
    const { service, transport } = provider(() => Response.json(envelope(bad)));
    expect(await service.generate(claim(), new AbortController().signal)).toMatchObject({ status: 'failed', errorCode: 'invalid_citation', usage: { totalTokens: 70, costCredits: null } });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it.each([[401, 'provider_auth'], [429, 'provider_rate_limited'], [504, 'provider_timeout']])('sanitizes HTTP %s and never drops charged usage', async (status, code) => {
    const { service } = provider(() => Response.json({ ...envelope(), error: { message: key } }, { status: Number(status) }));
    const result = await service.generate(claim(), new AbortController().signal);
    expect(result).toMatchObject({ status: 'failed', errorCode: code, usage: { totalTokens: 70, costCredits: null } });
    expect(JSON.stringify(result)).not.toContain(key);
  });
  it('keeps absent usage unknown instead of inventing free requests', async () => {
    const { service } = provider(() => Response.json({ ...envelope(), usage: undefined }));
    expect((await service.generate(claim(), new AbortController().signal)).usage).toMatchObject({ state: 'unknown', totalTokens: null, costCredits: null });
  });
  it('aborts the request before dispatch if already cancelled', async () => {
    const { service, transport } = provider(), c = new AbortController(); c.abort();
    expect(await service.generate(claim(), c.signal)).toMatchObject({ status: 'cancelled', usage: { state: 'not_sent' } });
    expect(transport).not.toHaveBeenCalled();
  });
  it('does not pay for an outline with no uniquely quotable source passage', async () => {
    const { service, transport } = provider(), task = claim();
    const source = task.snapshot.sources[0]!; source.body = '太短'; source.bodySha256 = createHash('sha256').update(source.body).digest('hex');
    expect(await service.generate(task, new AbortController().signal)).toMatchObject({ status: 'failed', errorCode: 'insufficient_evidence', usage: { state: 'not_sent' } });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('Bailian config across persisted Slim plan and chat jobs', () => {
  let db: Db | undefined;
  afterEach(async () => { await db?.close(); db = undefined; });
  it('retains the new model identity, source citations, idempotent save and completed tasks after reopening the store', async () => {
    db = await openTestDb();
    const [user] = await db.query<{ id: string }>('INSERT INTO users DEFAULT VALUES RETURNING id');
    const set = (await createStudySet(db, user!.id, { clientRequestId: randomUUID(), title: '百炼验收' })).studySet;
    const material = (await createTextMaterial(db, user!.id, set.id, { clientRequestId: randomUUID(), title: '原文', body: quote })).material;
    const store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config), plans = new SlimPlanService(db, store);
    const { build } = await plans.create(user!.id, set.id, { clientRequestId: randomUUID(), days: 1, dailyMinutes: 15, startDate: '2026-12-01', goal: '', sources: [{ materialId: material.id, version: 1 }] });
    const first = await store.claim();
    await store.settle(first!, await provider().service.generate(first!, new AbortController().signal));
    const saved = await plans.save(user!.id, set.id, build.id);
    expect(saved.build.job.providerConfig).toEqual(config);
    const planApi = new PlanService(db);
    await planApi.editTask(user!.id, set.id, saved.build.planId!, saved.build.taskIds[0]!, { clientRequestId: randomUUID(), version: 1, manualCompleted: true });
    const reopened = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config), replay = await new SlimPlanService(db, reopened).save(user!.id, set.id, build.id);
    expect(replay.replayed).toBe(true); expect(replay.build.planId).toBe(saved.build.planId);
    expect((await planApi.tasks(user!.id, set.id, saved.build.planId!)).items[0]?.manualCompletedAt).not.toBeNull();
    const chats = new ChatService(db, reopened), thread = (await chats.create(user!.id, set.id, { clientRequestId: randomUUID() })).thread;
    const message = await chats.send(user!.id, set.id, thread.id, { clientRequestId: randomUUID(), question: '路面有什么影响？', language: 'zh-CN', sources: [{ materialId: material.id, version: 1 }] });
    const second = await reopened.claim();
    await reopened.settle(second!, await provider(() => stream()).service.generate(second!, new AbortController().signal));
    expect((await chats.get(user!.id, set.id, thread.id)).turns[0]?.job).toMatchObject({ id: message.job.id, status: 'succeeded', providerConfig: config, result: { answer: answer.answer } });
  }, 30_000);
});
