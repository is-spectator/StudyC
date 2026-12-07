import { randomUUID } from 'node:crypto';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { NextRequest } from 'next/server';
import type { StatelessChatRequest } from '@/lib/types/chat';
import { prepareStudyCChat, type StudyCChatContext } from './chat';
import { studyCRequest } from './server';

const label = () => Type.String({ minLength: 1, maxLength: 16, description: 'A complete noun phrase naming the same measurable object as every other label (all area, all object counts, or all length). Never mix parking-lot area with cars, or use a bare verb such as 已售出. Letters/Han/spaces only; no digits, fractions, answers, instructions or HTML.' });
export const StudyCPracticeProposalSchema = Type.Object({
  version: Type.Literal(1),
  wholeLabel: label(),
  partLabels: Type.Array(label(), { minItems: 2, maxItems: 3, description: 'Complete noun phrases for nested subsets of the SAME measurable object; retain the object noun at every layer. e.g. 红色玩具汽车 → 红色电动玩具汽车 → 已售出的红色电动玩具汽车. A place/region cannot turn into object counts. Same count as factors.' }),
  factors: Type.Array(Type.Object({
    numerator: Type.Integer({ minimum: 1, maximum: 11 }), denominator: Type.Integer({ minimum: 2, maximum: 12 }),
  }, { additionalProperties: false }), { minItems: 2, maxItems: 3,
    description: 'Choose the actual mathematical parameters based on this learner and conversation. Each is a proper fraction; the server reduces them and computes the correct answer. Reduced denominator product <=96, drawable within a 12x12 grid.' }),
  focus: Type.Union([Type.Literal('reference'), Type.Literal('calculation'), Type.Literal('transfer')]),
  support: Type.Union([Type.Literal('guided'), Type.Literal('standard')]),
  reason: Type.String({ minLength: 1, maxLength: 240, description: 'Private rationale: state the common measurement (area/count/length), why all layers are nested subsets of it, and the available learner evidence/request motivating this change. State uncertainty; never invent diagnosis or mastery.' }),
}, { additionalProperties: false });
const Params = Type.Object({
  direction: Type.Union([Type.Literal('harder'), Type.Literal('easier'), Type.Literal('adapt'), Type.Literal('original')]),
  proposal: Type.Optional(StudyCPracticeProposalSchema),
}, { additionalProperties: false });
type Input = Static<typeof Params>;
export interface PracticeUpdate { sessionId: string; requestId: string; practiceId: string | null; sessionVersion: number }
interface Issue { path: string; code: string; message: string }
interface Result {
  changed: boolean; reason: string; practiceId: string | null; sessionVersion: number;
  issues?: Issue[]; correctionsRemaining?: number; retry?: 'correct_proposal' | 'same_proposal' | 'stop';
}

export const STUDYC_PRACTICE_DIRECTOR_RULES = `
# StudyC learner-grounded dynamic practice
You have change_practice_difficulty. YOU design the structured proposal: choose fractions, nested context labels, focus and support from the learner's actual request, current answers/draft, acknowledged help, relevant knowledge and available teaching profile. The server validates and compiles your proposal into the interactive canvas and computes all grading. It does not pick a canned level or silently substitute a different exercise.
Use harder/easier for requested difficulty changes (including “能难一点吗”), adapt for a requested new context, reading scaffold or targeted exercise after a difficulty is expressed, and original to restore the retained original task. Interpret intent: a quoted sentence is not a change request. Ordinary questions or requests for explanation should usually be answered on the current exercise, not force a new one. For “汽车例子” or “一步一步来”, adapt may retain the mathematics while changing real context or support. Never call such relabeling a harder exercise.
# Semantic validity is required before calling the tool
Numbers that pass arithmetic validation do not prove the story is valid. Before submitting, silently check all four conditions: (1) identify ONE additive measurement—area, count of a specific kind of object, or length; (2) wholeLabel and every partLabel measure that SAME thing; (3) each named group is a possible subset of its immediately preceding group; (4) every label is a complete, unambiguous noun phrase, not an action or a place substituted for the measured objects.
For object counts retain the same object noun at every layer. A valid illustrative car chain is 这批玩具汽车 → 红色玩具汽车 → 红色电动玩具汽车 → 已售出的红色电动玩具汽车. This is a semantic example, not a fixed exercise: choose an appropriate context/attributes and fractions for this learner. “停车场 → 小汽车” is invalid because a place's area is not a number of cars. “已售出” alone is invalid: specify WHAT was sold. Do not use incompatible successive groups such as red cars then blue cars, or roses then tulips.
For area, keep every label a region/area (for example 花圃区域 and 玫瑰种植区域); do not switch from land/flowerbed area to numbers of flowers, trees or vehicles. For length, retain lengths of the same strip/rope/path, not counts or area. If a proposed story fails any check, repair the labels before submitting; do not rely on the server's arithmetic compiler to catch a semantic error. Include the measurement/subset justification concisely in the private reason alongside the learner evidence.
For every non-original call, supply a complete proposal. For original, omit proposal. Use semantically nested labels: wholeLabel is the whole, each partLabel is a subset of the preceding group. Choose 2 or 3 proper fractions with denominators 2–12 and matching labels. Prefer modest denominators such as 2, 3, 4 or 6 when the evidence calls for readable diagrams, but select actual values rather than replaying a fixed example. Reduced denominator product must fit <=96 cells in a <=12 by <=12 grid. Increasing numbers alone does not necessarily improve challenge; consider reference depth, denominator burden and guided versus standard support.
Reason must cite only available facts: distinguish incorrect first attempts, corrections, helped answers and unsubmitted drafts. Knowledge states and profile are teaching inputs, not proof of a fixed ability or personality. Missing evidence stays unknown. Do not infer mastery from one correct answer, a request for challenge or a new exercise. Keep private rationale/profile out of spoken output; use them to adapt the teaching.
Call the tool BEFORE call_agent when changing the exercise. Never just invent a different problem in chat or on the whiteboard while leaving the original interactive canvas. Never submit HTML, executable code, final answers, grading rules or mastery claims.
A validation error returns field issues. Correct the proposal using those issues; at most TWO correction attempts after the first rejected proposal. No silent fallback. If retry=same_proposal, a network result is uncertain: retry exactly the same direction and proposal, never switch parameters. If retry=stop, stop changing and report the limitation accurately. Successful commit is allowed only once per turn.
After a confirmed change, read_scene again, then call_agent with the UPDATED current evidence for one short invitation or scaffold for that activity, without giving the answer. A commit means the host was asked to render it; do not claim rendering was confirmed without an acknowledgement. changed=false means no new change; do not claim a harder or new canvas. On failure retain the current exercise and do not promise a replacement.
Original submissions and help remain attached to their original activity. A practice instance has its own inputs, submissions and help; identical mathematics can carry prior assistance across presentations. Never merge histories or call a repeat an independent first attempt.
`;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
function validationIssues(value: unknown): Issue[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).flatMap(item => item && typeof item === 'object' && typeof item.path === 'string'
    && typeof item.code === 'string' && typeof item.message === 'string'
    ? [{ path: item.path.slice(0, 160), code: item.code.slice(0, 80), message: item.message.slice(0, 500) }] : []);
}

/** Model proposes data; the authenticated server owns compilation, state and grading. */
export function buildStudyCPracticeTool(opts: {
  request: NextRequest; body: StatelessChatRequest; context: StudyCChatContext;
  onApplied: (change: PracticeUpdate) => Promise<void>;
}): AgentTool<typeof Params, Result> {
  const attempts = new Map<string, { id: string; payload: Record<string, unknown>; transportTries: number; invalid?: Issue[] }>();
  let uncertain: string | null = null, committedSignature: string | null = null, rejected = 0, stopped = false;
  let completed: Result | undefined;
  const result = (details: Result, isError = false) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(details) }], details, ...(isError ? { isError: true } : {}),
  });
  const refused = (reason: string, extra: Partial<Result> = {}) => result({ changed: false, reason,
    practiceId: opts.context.practiceId, sessionVersion: opts.context.expectedVersion, retry: 'stop', ...extra }, true);
  const invalid = (issues: Issue[]) => {
    rejected += 1;
    return refused('提案没有通过校验，当前题目未因该提案改变。请按字段问题修正，不要另给口头替代题。', {
      issues, correctionsRemaining: Math.max(0, 3 - rejected), retry: rejected < 3 ? 'correct_proposal' : 'stop',
    });
  };
  return {
    name: 'change_practice_difficulty', label: '按学情调整当前练习',
    description: 'Design and apply a structured learner-grounded fraction practice, adapt its context/scaffold, or restore the original. YOU choose proposal parameters and rationale; server validates, renders and grades. Non-original requires proposal. Never supply HTML, answers or grading. Ordinary explanation needs no change.',
    parameters: Params, executionMode: 'sequential',
    execute: async (_toolCallId, params: Input) => {
      if (completed) return result({ ...completed, changed: false, reason: '本轮已确认调整，请围绕服务器当前练习继续。' });
      if (stopped || rejected >= 3) return refused('本轮已停止调整，当前课堂记录仍保留；请先处理刚才的问题再重试。');
      if (opts.context.visibleOutputStarted) return refused('本轮已经开始讲解，请下一轮再调整练习；当前画布没有因本次请求改变。');
      if (!Value.Check(Params, params) || (params.direction !== 'original' && !params.proposal) || (params.direction === 'original' && params.proposal)) {
        return invalid([{ path: 'proposal', code: 'schema', message: '非original必须提交完整proposal；original不带proposal。只能使用工具schema列出的字段与范围。' }]);
      }
      const signature = stable(params);
      if (committedSignature && committedSignature !== signature) return refused('本轮已有提案保存成功，不能再提交另一题；请先恢复已保存的课堂。');
      if (uncertain && uncertain !== signature) return refused('上一次保存结果尚未确认，只能原样重试同一个提案，不能换参数。', { retry: 'same_proposal' });
      let attempt = attempts.get(signature);
      if (attempt?.invalid) return invalid(attempt.invalid);
      if (!attempt) {
        attempt = { id: randomUUID(), transportTries: 0, payload: {
          expectedVersion: opts.context.expectedVersion, stepId: opts.context.stepId, direction: params.direction,
          ...(params.proposal ? { proposal: structuredClone(params.proposal) } : {}),
          practiceId: opts.context.practiceId, draftRevision: opts.context.draftRevision,
        } };
        attempts.set(signature, attempt);
      }
      if (attempt.transportTries >= 2) { stopped = true; return refused('保存结果仍未确认，请同步课堂后再提问；没有换用其他题目。'); }
      let response: Response, payload: any;
      try {
        attempt.transportTries += 1;
        response = await studyCRequest(opts.request.headers, opts.context.sessionId, 'native-practice', { clientRequestId: attempt.id, ...attempt.payload });
        payload = await response.json();
      } catch {
        uncertain = signature; opts.context.contextInvalid = true;
        return refused('连接异常，保存结果尚未确认。请原样重试同一提案一次，不要换题或声称成功。', { retry: 'same_proposal' });
      }
      if (!response.ok) {
        if (response.status === 400 && payload.error?.code === 'invalid_practice_proposal') {
          uncertain = null; opts.context.contextInvalid = false;
          attempt.invalid = validationIssues(payload.error.issues);
          if (!attempt.invalid.length) attempt.invalid = [{ path: 'proposal', code: 'invalid_practice_proposal', message: payload.error.message ?? '请按结构与数学约束修正提案。' }];
          return invalid(attempt.invalid);
        }
        if (response.status >= 500) {
          uncertain = signature; opts.context.contextInvalid = true;
          return refused('服务暂时没有确认保存结果，只能原样重试同一提案。', { retry: 'same_proposal' });
        }
        stopped = true; opts.context.contextInvalid = true;
        return refused(payload.error?.message ?? '课堂状态已变化，请同步后重新提问。');
      }
      uncertain = null;
      const session = payload.session;
      if (session?.id !== opts.context.sessionId || !Number.isSafeInteger(session.version)) {
        stopped = true; opts.context.contextInvalid = true;
        return refused('练习调整回执无效，请同步课堂。');
      }
      const changed = payload.changed === true;
      const scopeChanged = (session.practice?.id ?? null) !== opts.context.practiceId;
      const replayedCommit = payload.replayed === true && (scopeChanged || session.version !== opts.context.expectedVersion);
      if (payload.replayed === true && payload.receipt?.sessionVersion !== session.version) {
        stopped = true; opts.context.contextInvalid = true;
        return refused('其他页面已经更新课堂，请重新同步后提问。');
      }
      if (!changed && !replayedCommit) {
        opts.context.contextInvalid = false;
        completed = { changed: false, reason: payload.reason ?? '当前练习没有改变，原有输入和记录保持不变。',
          practiceId: session.practice?.id ?? null, sessionVersion: session.version };
        return result(completed);
      }
      committedSignature = signature;
      opts.context.contextInvalid = true;
      await opts.onApplied({ sessionId: session.id, requestId: opts.context.nativeRequestId,
        practiceId: session.practice?.id ?? null, sessionVersion: session.version });
      const refreshed = await prepareStudyCChat(opts.request, opts.body);
      if (refreshed.expectedVersion !== session.version || refreshed.practiceId !== (session.practice?.id ?? null)) {
        stopped = true; return refused('其他页面已经更新课堂，请重新同步后提问。');
      }
      Object.assign(opts.context, refreshed, { clientRequestId: opts.context.clientRequestId, turnId: opts.context.turnId, contextInvalid: false });
      completed = { changed, reason: changed ? '模型提案已通过服务器校验并保存，已通知课堂显示；原题记录仍保留。' : '已同步先前成功保存的提案，没有重复创建练习。',
        practiceId: opts.context.practiceId, sessionVersion: opts.context.expectedVersion };
      return result(completed);
    },
  };
}
