import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { StatelessChatRequest } from '@/lib/types/chat';
import { prepareStudyCChat, studyCExposureGate } from '@/lib/studyc/chat';
import { buildStudyCPracticeTool } from '@/lib/studyc/practice-tool';
import { configuredOrigin, readStudyCSession } from '@/lib/studyc/server';

const id = '2734b51d-4490-4432-b833-3b51c63d7479';
const nativeRequestId = 'c3333333-3333-4333-8333-333333333333';
const practiceId = 'f4444444-4444-4444-8444-444444444444';
const userId = 'a1111111-1111-4111-8111-111111111111';
const headers = new Headers({ cookie: 'studyc-private=synthetic-session' });
const request = { headers } as NextRequest;
const current = { sessionId: id, sessionVersion: 8, stepId: 'practice', courseTitle: '分数课程',
  step: { id: 'practice', title: '现在这道题', prompt: '请观察整个图形。' },
  currentDraft: { status: 'unsubmitted_not_evidence', revision: 2, answer: null },
  currentAnswers: [], deliveredHelp: [], profile: { readingSupport: 'step-by-step' },
  policy: '不要报出最后的答案。' };
const input = () => ({ studycRequestId: nativeRequestId, apiKey: 'browser-key-must-not-travel', baseUrl: 'https://untrusted.example',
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


describe('controlled Director difficulty tool', () => {
  it('changes the actual activity through the authenticated server, then rebases teacher evidence and E scope', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    fetched.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
      if (url.endsWith('/native-practice')) return Response.json({ changed: true, session: { id, version: 9, practice: { id: practiceId } } });
      if (url.endsWith('/native-context')) return Response.json({ aiContext: { ...current, practiceId, sessionVersion: 9,
        step: { id: 'practice', title: '三层挑战', task: { prompt: '3/4 × 2/3 × 1/2' } }, currentDraft: { revision: 0, answer: null } } });
      if (url.endsWith('/native-exposure')) return Response.json({ session: { practice: { deliveries: [{ id: 'd1111111-1111-4111-8111-111111111111', source: 'model', status: 'issued' }] } } });
      throw new Error('Unexpected URL');
    });
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied });
    const result = await tool.execute('test', { direction: 'harder' });
    expect(result.details).toMatchObject({ changed: true, practiceId, sessionVersion: 9 });
    expect(onApplied).toHaveBeenCalledWith({ sessionId: id, requestId: nativeRequestId, practiceId, sessionVersion: 9 });
    expect(context.practiceId).toBe(practiceId);
    expect(context.evidenceNote).toContain('三层挑战');
    expect(JSON.stringify(body.storeState)).not.toContain('请观察整个图形');
    const mutation = fetched.mock.calls.find(call => call[0].endsWith('/native-practice'));
    expect(JSON.parse(mutation![1].body)).toMatchObject({ expectedVersion: 8, stepId: 'practice', direction: 'harder', practiceId: null, draftRevision: null });
    const exposure = await studyCExposureGate(request, context)({ type: 'text_delta', data: { content: '先读新的三层条件。' } });
    expect(exposure).toMatchObject({ practiceId, nativeRequestId });
    const issue = fetched.mock.calls.find(call => call[0].endsWith('/native-exposure'));
    expect(JSON.parse(issue![1].body)).toMatchObject({ expectedVersion: 9, practiceId });
  });
  it('rebases a replayed committed switch without claiming another difficulty change', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    fetched.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
      if (url.endsWith('/native-practice')) return Response.json({ changed: false, replayed: true, receipt: { sessionVersion: 9 }, session: { id, version: 9, practice: { id: practiceId } } });
      return Response.json({ aiContext: { ...current, practiceId, sessionVersion: 9 } });
    });
    const result = await buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', { direction: 'harder' });
    expect(result.details).toMatchObject({ changed: false, practiceId, sessionVersion: 9 });
    expect(context.practiceId).toBe(practiceId);
    expect(onApplied).toHaveBeenCalledOnce();
  });
  it('keeps the preset boundary and existing input when already at that level', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    const original = fetched.getMockImplementation()! as (url: string, init?: unknown) => Promise<Response>;
    fetched.mockImplementation((url: string, init: unknown) => url.endsWith('/native-practice')
      ? Promise.resolve(Response.json({ changed: false, reason: '已经是最高挑战级别。', session: { id, version: 8, practice: null } })) : original(url, init));
    const result = await buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', { direction: 'harder' });
    expect(result.details).toMatchObject({ changed: false, reason: '已经是最高挑战级别。' });
    expect(onApplied).not.toHaveBeenCalled();
    expect(context.expectedVersion).toBe(8);
  });
  it('does not switch an activity after a teaching output has already started', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    context.visibleOutputStarted = true;
    const result = await buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', { direction: 'harder' });
    expect(result).toMatchObject({ isError: true });
    expect(fetched.mock.calls.filter(call => call[0].endsWith('/native-practice'))).toHaveLength(0);
  });
  it('refreshes a committed canvas but refuses old-context speech if the authoritative reread fails', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    fetched.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
      if (url.endsWith('/native-practice')) return Response.json({ changed: true, session: { id, version: 9, practice: { id: practiceId } } });
      return Response.json({}, { status: 409 });
    });
    await expect(buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', { direction: 'harder' })).rejects.toThrow();
    expect(onApplied).toHaveBeenCalled();
    await expect(studyCExposureGate(request, context)({ type: 'text_delta', data: { content: '不应显示的旧题说明' } })).rejects.toThrow('练习已经变化');
  });
});
