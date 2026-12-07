import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import type { StatelessChatRequest } from '@/lib/types/chat';
import { prepareStudyCChat, studyCExposureGate } from '@/lib/studyc/chat';
import { buildStudyCPracticeTool, STUDYC_PRACTICE_DIRECTOR_RULES } from '@/lib/studyc/practice-tool';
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
  currentAnswers: [], deliveredHelp: [], profile: { readingSupport: 'step-by-step', strengths: ['愿意尝试'] },
  knowledge: [{ knowledgeId: 'nested-reference', status: 'needs_consolidation', evidenceCount: 2 }],
  learningHistory: { originalAttempts: [{ correct: false, helpLevel: 'I' }], recentPractices: [{ correct: true, helpLevel: 'E' }] },
  policy: '不要报出最后的答案。' };
const proposal = { version: 1 as const, wholeLabel: '整块农场', partLabels: ['蔬菜区域', '番茄区域', '采收区域'],
  factors: [{ numerator: 3, denominator: 4 }, { numerator: 2, denominator: 3 }, { numerator: 1, denominator: 2 }],
  focus: 'reference' as const, support: 'standard' as 'guided' | 'standard', reason: '孩子明确要求挑战；当前参照范围仍需观察，先保留可视结构。' };
const harder = () => ({ direction: 'harder' as const, proposal: structuredClone(proposal) });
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
    expect(context.evidenceNote).toContain('needs_consolidation');
    expect(context.evidenceNote).toContain('learningHistory');
    expect(context.evidenceNote).toContain('Helped success is not independent mastery');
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
    const result = await tool.execute('test', harder());
    expect(result.details).toMatchObject({ changed: true, practiceId, sessionVersion: 9 });
    expect(onApplied).toHaveBeenCalledWith({ sessionId: id, requestId: nativeRequestId, practiceId, sessionVersion: 9 });
    expect(context.practiceId).toBe(practiceId);
    expect(context.evidenceNote).toContain('三层挑战');
    expect(JSON.stringify(body.storeState)).not.toContain('请观察整个图形');
    const mutation = fetched.mock.calls.find(call => call[0].endsWith('/native-practice'));
    expect(JSON.parse(mutation![1].body)).toMatchObject({ expectedVersion: 8, stepId: 'practice', direction: 'harder', practiceId: null, draftRevision: null, proposal });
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
    const result = await buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', harder());
    expect(result.details).toMatchObject({ changed: false, practiceId, sessionVersion: 9 });
    expect(context.practiceId).toBe(practiceId);
    expect(onApplied).toHaveBeenCalledOnce();
  });
  it('keeps current input when original is already active and the server confirms no change', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    const original = fetched.getMockImplementation()! as (url: string, init?: unknown) => Promise<Response>;
    fetched.mockImplementation((url: string, init: unknown) => url.endsWith('/native-practice')
      ? Promise.resolve(Response.json({ changed: false, reason: '当前已经是原题。', session: { id, version: 8, practice: null } })) : original(url, init));
    const result = await buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', { direction: 'original' });
    expect(result.details).toMatchObject({ changed: false, reason: '当前已经是原题。' });
    expect(onApplied).not.toHaveBeenCalled();
    expect(context.expectedVersion).toBe(8);
  });
  it('does not switch an activity after a teaching output has already started', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    context.visibleOutputStarted = true;
    const result = await buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', harder());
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
    await expect(buildStudyCPracticeTool({ request, body, context, onApplied }).execute('test', harder())).rejects.toThrow();
    expect(onApplied).toHaveBeenCalled();
    await expect(studyCExposureGate(request, context)({ type: 'text_delta', data: { content: '不应显示的旧题说明' } })).rejects.toThrow('练习已经变化');
  });
});


describe('model-proposed exercise revisions', () => {
  it('keeps measurement division as the objective, rejecting nested multiplication before any mutation', async () => {
    let committed = false;
    const demonstratedExample = { source: 'reviewed_teaching_example', factors: [{ numerator: 3, denominator: 4 }, { numerator: 1, denominator: 8 }], novelPracticeAllowed: false };
    fetched.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
      if (url.endsWith('/native-practice')) { committed = true; return Response.json({ changed: true, session: { id, version: 9, practice: { id: practiceId } } }); }
      return Response.json({ aiContext: { ...current, practiceMathOperation: 'divide', practiceGeneration: { demonstratedExample }, ...(committed ? { practiceId, sessionVersion: 9 } : {}) } });
    });
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    expect(context.practiceMathOperation).toBe('divide');
    expect(context.evidenceNote).toContain(JSON.stringify(demonstratedExample));
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('practiceGeneration.demonstratedExample');
    expect(body.config.agentConfigs?.[0].persona).toContain('总量÷每份量=份数');
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied });
    expect((await tool.execute('wrong objective', harder())).details?.issues?.[0].code).toBe('objective_mismatch');
    expect(fetched.mock.calls.filter(call => call[0].endsWith('/native-practice'))).toHaveLength(0);
    const division = { direction: 'adapt' as const, proposal: { version: 1 as const, mathOperation: 'divide' as const, measurementUnit: '升' as const,
      wholeLabel: '果汁', partLabels: ['果汁总量', '每瓶果汁'], factors: [{ numerator: 5, denominator: 6 }, { numerator: 1, denominator: 6 }],
      focus: 'reference' as const, support: 'guided' as const, reason: '孩子混淆总量和每瓶量，仍用升比较同一种果汁，逐步区分数量角色。' } };
    expect((await tool.execute('division', division)).details?.changed).toBe(true);
    const call = fetched.mock.calls.find(call => call[0].endsWith('/native-practice'));
    expect(JSON.parse(call![1].body).proposal).toEqual(division.proposal);
    expect(context.practiceMathOperation).toBe('divide');
    expect(context.evidenceNote).toContain(JSON.stringify(demonstratedExample));
    expect(onApplied).toHaveBeenCalledTimes(1);
  });
  it('does not apply division proposals to an existing multiplication classroom', async () => {
    const body = input(), context = await prepareStudyCChat(request, body);
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied: vi.fn(async () => {}) });
    const change = harder();
    Object.assign(change.proposal, { mathOperation: 'divide', measurementUnit: '升' });
    expect((await tool.execute('wrong course', change)).details?.issues?.[0].code).toBe('objective_mismatch');
    expect(fetched.mock.calls.filter(call => call[0].endsWith('/native-practice'))).toHaveLength(0);
  });
  it('exposes real proposal fields and evidence rules, never a canned-level instruction', () => {
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('YOU design the structured proposal');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('Ordinary questions');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('knowledge');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('Semantic validity is required');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('ONE additive measurement');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('complete, unambiguous noun phrase');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('停车场 → 小汽车');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('已售出的红色电动玩具汽车');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).toContain('not a fixed exercise');
    expect(STUDYC_PRACTICE_DIRECTOR_RULES).not.toContain('two reviewed difficulty presets');
  });
  it('passes model-chosen context, fractions, scaffolding and rationale unchanged, allowing validated correction with a new key', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    let mutations = 0;
    fetched.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
      if (url.endsWith('/native-practice')) {
        mutations += 1;
        return mutations === 1 ? Response.json({ error: { code: 'invalid_practice_proposal', message: '网格太大', issues: [{ path: 'proposal.factors', code: 'grid_limit', message: '约分后格数必须不超过96。' }] } }, { status: 400 })
          : Response.json({ changed: true, session: { id, version: 9, practice: { id: practiceId } } });
      }
      return Response.json({ aiContext: { ...current, practiceId, sessionVersion: 9 } });
    });
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied });
    const first = harder(); first.proposal.factors = [{ numerator: 1, denominator: 11 }, { numerator: 1, denominator: 12 }, { numerator: 1, denominator: 2 }];
    const rejected = await tool.execute('bad', first);
    expect(rejected.details).toMatchObject({ changed: false, retry: 'correct_proposal', correctionsRemaining: 2, issues: [{ code: 'grid_limit' }] });
    const revised = { direction: 'adapt' as const, proposal: { ...structuredClone(proposal), wholeLabel: '全部汽车', partLabels: ['红色汽车', '电动汽车'], factors: [{ numerator: 2, denominator: 3 }, { numerator: 1, denominator: 4 }], support: 'guided' as const, reason: '孩子要求汽车例子并表示读题困难；保留两层并逐步展示。' } };
    expect((await tool.execute('fixed', revised)).details).toMatchObject({ changed: true });
    const calls = fetched.mock.calls.filter(call => call[0].endsWith('/native-practice')).map(call => JSON.parse(call[1].body));
    expect(calls[1].proposal).toEqual(revised.proposal);
    expect(calls[0].clientRequestId).not.toBe(calls[1].clientRequestId);
    await tool.execute('second commit', harder());
    expect(fetched.mock.calls.filter(call => call[0].endsWith('/native-practice'))).toHaveLength(2);
  });
  it('stops after the initial rejected proposal plus two corrections and never uses a fallback', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    const original = fetched.getMockImplementation()! as (url: string, init?: unknown) => Promise<Response>;
    fetched.mockImplementation((url: string, init: unknown) => url.endsWith('/native-practice')
      ? Promise.resolve(Response.json({ error: { code: 'invalid_practice_proposal', issues: [{ path: 'proposal', code: 'difficulty_mismatch', message: '未比当前题增加挑战。' }] } }, { status: 400 })) : original(url, init));
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied });
    for (let i = 0; i < 3; i++) { const data = harder(); data.proposal.reason = '修正依据' + i; await tool.execute('try-' + i, data); }
    expect((await tool.execute('over limit', harder())).details).toMatchObject({ changed: false, retry: 'stop' });
    expect(fetched.mock.calls.filter(call => call[0].endsWith('/native-practice'))).toHaveLength(3);
    expect(onApplied).not.toHaveBeenCalled();
    expect(context.practiceId).toBeNull();
  });
  it('retries an uncertain commit only with identical parameters and the same idempotency key', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    let mutations = 0;
    fetched.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/auth/web/session')) return Response.json({ userId, csrfToken: 'a'.repeat(43) });
      if (url.endsWith('/native-practice')) { if (++mutations === 1) throw new Error('timeout'); return Response.json({ changed: false, replayed: true, receipt: { sessionVersion: 9 }, session: { id, version: 9, practice: { id: practiceId } } }); }
      return Response.json({ aiContext: { ...current, practiceId, sessionVersion: 9 } });
    });
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied });
    expect((await tool.execute('uncertain', harder())).details?.retry).toBe('same_proposal');
    const other = harder(); other.proposal.support = 'guided';
    expect((await tool.execute('different', other)).details?.retry).toBe('same_proposal');
    await tool.execute('exact retry', harder());
    const calls = fetched.mock.calls.filter(call => call[0].endsWith('/native-practice')).map(call => JSON.parse(call[1].body));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(context.practiceId).toBe(practiceId);
    expect(context.contextInvalid).toBe(false);
  });
  it('rejects missing proposals and arbitrary executable or grading fields before mutation', async () => {
    const body = input(), context = await prepareStudyCChat(request, body), onApplied = vi.fn(async () => {});
    const tool = buildStudyCPracticeTool({ request, body, context, onApplied });
    expect((await tool.execute('missing', { direction: 'adapt' })).details?.changed).toBe(false);
    const unsafe = { ...harder(), proposal: { ...proposal, html: '<script>bad()</script>', answer: '1/4' } };
    expect((await tool.execute('extra', unsafe)).details?.changed).toBe(false);
    expect(fetched.mock.calls.filter(call => call[0].endsWith('/native-practice'))).toHaveLength(0);
  });
});
