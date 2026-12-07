import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { StatelessChatRequest } from '@/lib/types/chat';
import { prepareStudyCChat, studyCExposureGate } from '@/lib/studyc/chat';
import { configuredOrigin, readStudyCSession } from '@/lib/studyc/server';

const id = '2734b51d-4490-4432-b833-3b51c63d7479';
const userId = 'a1111111-1111-4111-8111-111111111111';
const headers = new Headers({ cookie: 'studyc-private=synthetic-session' });
const request = { headers } as NextRequest;
const current = { sessionId: id, sessionVersion: 8, stepId: 'practice', courseTitle: '分数课程',
  step: { id: 'practice', title: '现在这道题', prompt: '请观察整个图形。' },
  currentDraft: { status: 'unsubmitted_not_evidence', revision: 2, answer: null },
  currentAnswers: [], deliveredHelp: [], profile: { readingSupport: 'step-by-step' },
  policy: '不要报出最后的答案。' };
const input = () => ({ apiKey: 'browser-key-must-not-travel', baseUrl: 'https://untrusted.example',
  providerType: 'malicious-provider', model: 'browser-model',
  userProfile: { bio: 'future-answer-copy' },
  config: { agentIds: ['client-persona'] }, messages: [],
  storeState: { stage: { id: `studyc-${id}`, description: 'future-answer-copy' },
    scenes: [{ id: 'future', content: { html: '<script>future-answer-copy</script>' } }],
    currentSceneId: 'future', outlines: [{ title: 'future-answer-copy' }], mode: 'playback', whiteboardOpen: false },
}) as unknown as StatelessChatRequest;
let fetched: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv('STUDYC_API_ORIGIN', 'http://127.0.0.1:18803');
  vi.stubEnv('STUDYC_WEB_ORIGIN', 'http://127.0.0.1:5203');
  fetched = vi.fn(async (url: string) => {
    if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
    if (url.endsWith('/native-context')) return Response.json({ session: {}, aiContext: current });
    if (url.endsWith('/native-exposure')) return Response.json({ session: { deliveries: [{ id: 'd1111111-1111-4111-8111-111111111111', source: 'model', status: 'issued' }] } });
    throw new Error(`Unexpected URL ${url}`);
  });
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('StudyC native identity and current scene boundary', () => {
  it('does not create an anonymous identity when there is no account cookie', async () => {
    expect(await readStudyCSession(new Headers())).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });
  it('refuses an expired account rather than accepting a request-supplied owner', async () => {
    fetched.mockResolvedValue(Response.json({}, { status: 401 }));
    expect(await readStudyCSession(headers)).toBeNull();
  });
  it('rejects configured credential-bearing URLs', () => {
    vi.stubEnv('STUDYC_API_ORIGIN', 'https://name:password@example.com');
    expect(() => configuredOrigin('STUDYC_API_ORIGIN')).toThrow();
  });
  it('uses the server current step and removes future scenes, scripts and client provider overrides', async () => {
    const body = input();
    const context = await prepareStudyCChat(request, body);
    expect(context).toMatchObject({ sessionId: id, stepId: 'practice', expectedVersion: 8 });
    expect(context.evidenceNote).toContain('SERVER-AUTHORITATIVE CURRENT LEARNING STATE');
    expect(context.evidenceNote).toContain('unsubmitted_not_evidence');
    expect(context.evidenceNote).not.toContain('future-answer-copy');
    expect(body.storeState.scenes).toHaveLength(1);
    expect(body.storeState.currentSceneId).toBe(`studyc-${id}-scene-0`);
    expect(JSON.stringify(body)).not.toContain('future-answer-copy');
    expect(JSON.stringify(body)).not.toContain('browser-key-must-not-travel');
    expect(body.apiKey).toBe('');
    expect(body.baseUrl).toBeUndefined();
    expect(body.model).toBeUndefined();
    expect(body.config.agentIds).toEqual(['default-1']);
    expect(body.config.agentConfigs?.[0].persona).toContain('不要报出最后的答案');
    const contextFetch = fetched.mock.calls.find(call => call[0].endsWith('/native-context'));
    expect(contextFetch?.[1].headers['X-PlanPlan-Expected-User']).toBe(userId);
    expect(contextFetch?.[1].redirect).toBe('error');
  });
  it('will not call native AI when StudyC cannot authorize the course', async () => {
    fetched.mockImplementation(async (url: string) => url.endsWith('/v1/auth/web/session')
      ? Response.json({ userId, csrfToken: 'a'.repeat(43) }) : Response.json({}, { status: 404 }));
    await expect(prepareStudyCChat(request, input())).rejects.toThrow('课堂已变化');
  });
});

describe('native AI exposure before visible output', () => {
  it('records first visible content once, and keeps an explicit excerpt rather than inventing the full transcript', async () => {
    const context = await prepareStudyCChat(request, input());
    const gate = studyCExposureGate(request, context);
    expect(await gate({ type: 'thinking', data: { stage: 'director' } })).toBeNull();
    const delivery = await gate({ type: 'text_delta', data: { content: '先看整个图形。' } });
    expect(delivery?.sessionId).toBe(id);
    expect(await gate({ type: 'text_delta', data: { content: '再看阴影。' } })).toBeNull();
    const calls = fetched.mock.calls.filter(call => call[0].endsWith('/native-exposure'));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0][1].body)).toMatchObject({ expectedVersion: 8, stepId: 'practice',
      text: 'OpenMAIC 原生 AI 讲解开始（首段摘录）：先看整个图形。' });
    expect(calls[0][1].headers.origin).toBe('http://127.0.0.1:5203');
    expect(calls[0][1].headers['X-CSRF-Token']).toBe('a'.repeat(43));
  });
  it('refuses visible output if the help record cannot be confirmed', async () => {
    const context = await prepareStudyCChat(request, input());
    const original = fetched.getMockImplementation()! as (url: string, init?: unknown) => Promise<Response>;
    fetched.mockImplementation((url: string, init: unknown) => url.endsWith('/native-exposure')
      ? Promise.resolve(Response.json({}, { status: 409 })) : original(url, init));
    await expect(studyCExposureGate(request, context)({ type: 'text_delta', data: { content: '一段讲解' } }))
      .rejects.toThrow('尚未保存');
  });
  it('counts native whiteboard projection as assistance even without spoken text', async () => {
    const context = await prepareStudyCChat(request, input());
    const gate = studyCExposureGate(request, context);
    expect(await gate({ type: 'whiteboard', data: { kind: 'open', stageId: `studyc-${id}`, manualVisibilityRevision: 1 } })).toBeNull();
    expect(await gate({ type: 'whiteboard', data: { kind: 'projection', stageId: `studyc-${id}`, lastSeq: 1 } })).not.toBeNull();
    const call = fetched.mock.calls.find(call => call[0].endsWith('/native-exposure'));
    expect(JSON.parse(call![1].body).text).toContain('不包含完整讲解正文');
  });
});
