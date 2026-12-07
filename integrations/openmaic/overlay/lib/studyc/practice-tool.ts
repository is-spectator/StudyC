import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { NextRequest } from 'next/server';
import type { StatelessChatRequest } from '@/lib/types/chat';
import { prepareStudyCChat, type StudyCChatContext } from './chat';
import { studyCRequest } from './server';

const Params = Type.Object({
  direction: Type.Union([Type.Literal('harder'), Type.Literal('easier'), Type.Literal('original')]),
}, { additionalProperties: false });
export interface PracticeUpdate { sessionId: string; requestId: string; practiceId: string | null; sessionVersion: number }
interface Result { changed: boolean; reason: string; practiceId: string | null; sessionVersion: number }

export const STUDYC_PRACTICE_DIRECTOR_RULES = `
# StudyC controlled practice changes
You have the server tool change_practice_difficulty. When the learner asks you to make the CURRENT exercise harder/easier or return to the original, including a polite question such as “能难一点吗”, call this tool BEFORE call_agent. Interpret their intent; quoted examples or descriptions of what someone else said are not permission to change the exercise.
Only this tool may select an exercise. Do not delegate invented alternative problems to the teacher or substitute a whiteboard drawing for updating the interactive canvas. The tool selects a reviewed preset, never arbitrary model-authored HTML, numbers, answers, or grading.
After a successful change, read_scene again and then call_agent with the UPDATED server evidence. Ask for one short invitation to work on that current exercise, without giving the answer. A successful commit means the host was asked to display the new exercise; do not claim the browser has rendered it unless display is confirmed.
If changed=false, explain the returned preset boundary truthfully; do not claim the canvas became harder again. If the tool fails, say the change was not confirmed; do not invent a replacement problem. There are currently two reviewed difficulty presets, not unlimited generation.
Make at most one change per turn, before any teaching text or drawing. Original submissions and help belong to the original activity; a practice instance has its own input, submissions and help. Never combine them or infer mastery from selecting a difficulty.
`;

/** A server-owned Director tool, not an authoring tool or an arbitrary scene patch. */
export function buildStudyCPracticeTool(opts: {
  request: NextRequest; body: StatelessChatRequest; context: StudyCChatContext;
  onApplied: (change: PracticeUpdate) => Promise<void>;
}): AgentTool<typeof Params, Result> {
  const operationId = randomUUID();
  let selectedDirection: string | undefined;
  let completed: Result | undefined;
  const result = (details: Result, isError = false) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(details) }], details, ...(isError ? { isError: true } : {}),
  });
  const refused = (reason: string) => result({ changed: false, reason,
    practiceId: opts.context.practiceId, sessionVersion: opts.context.expectedVersion }, true);
  return {
    name: 'change_practice_difficulty', label: '调整当前练习难度',
    description: 'Select a server-reviewed harder/easier practice or return to the original. Updates the actual interactive classroom, preserving original answers. Call before teaching output; never supply question text, HTML, answers or grading.',
    parameters: Params, executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      if (completed) return result({ ...completed, changed: false, reason: '本轮已处理这次调整，请围绕服务器当前练习继续。' });
      if (opts.context.visibleOutputStarted) return refused('本轮已经开始讲解，请下一轮再调整练习；当前画布没有因本次工具请求改变。');
      if (selectedDirection && selectedDirection !== params.direction) return refused('一次提问只能选择一个练习方向。');
      selectedDirection = params.direction;
      const response = await studyCRequest(opts.request.headers, opts.context.sessionId, 'native-practice', {
        clientRequestId: operationId, expectedVersion: opts.context.expectedVersion,
        stepId: opts.context.stepId, direction: params.direction,
        practiceId: opts.context.practiceId, draftRevision: opts.context.draftRevision,
      });
      const payload = await response.json();
      if (!response.ok) return refused(payload.error?.message ?? '练习调整没有确认，请先同步当前课堂。');
      const session = payload.session;
      if (session?.id !== opts.context.sessionId || !Number.isSafeInteger(session.version)) return refused('练习调整回执无效，请重新同步课堂。');
      const changed = payload.changed === true;
      const scopeChanged = (session.practice?.id ?? null) !== opts.context.practiceId;
      const replayedCommit = payload.replayed === true && scopeChanged;
      if (replayedCommit && payload.receipt?.sessionVersion !== session.version) {
        opts.context.contextInvalid = true;
        return refused('其他页面已经更新课堂，请重新同步后提问。');
      }
      if (!changed && !replayedCommit) {
        completed = { changed: false, reason: payload.reason ?? '已经是当前练习，原有输入和记录保持不变。',
          practiceId: session.practice?.id ?? null, sessionVersion: session.version };
        return result(completed);
      }
      // The commit is already authoritative. Even a later context read failure
      // must refresh the canvas and must never let old-context speech continue.
      opts.context.contextInvalid = true;
      await opts.onApplied({ sessionId: session.id, requestId: opts.context.nativeRequestId,
        practiceId: session.practice?.id ?? null, sessionVersion: session.version });
      const refreshed = await prepareStudyCChat(opts.request, opts.body);
      if (refreshed.expectedVersion !== session.version || refreshed.practiceId !== (session.practice?.id ?? null)) {
        return refused('其他页面已经更新课堂，请重新同步后提问。');
      }
      Object.assign(opts.context, refreshed, { clientRequestId: opts.context.clientRequestId,
        turnId: opts.context.turnId, contextInvalid: false });
      completed = { changed, reason: changed ? '审核练习已保存，已通知课堂显示。原题输入和答题记录仍保留。' : '已同步先前已成功的调整；没有再次创建练习。',
        practiceId: opts.context.practiceId, sessionVersion: opts.context.expectedVersion };
      return result(completed);
    },
  };
}
