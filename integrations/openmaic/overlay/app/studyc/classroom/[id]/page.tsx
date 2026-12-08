import isEqual from 'lodash/isEqual';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { isStageIdTakenError } from '@/lib/persistence/owner-bound-document-store';
import { StudyCClassroom } from '@/components/studyc/StudyCClassroom';
import { configuredOrigin, readStudyCSession, SESSION_ID, studyCRequest } from '@/lib/studyc/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata = { title: 'StudyC 课堂', description: '跟着孩子的理解，一步一步学会。', icons: { icon: '/studyc/mark.svg', apple: '/studyc/mark.svg' } };

export default async function StudyCClassroomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!SESSION_ID.test(id)) notFound();
  const requestHeaders = new Headers(await headers());
  const account = await readStudyCSession(requestHeaders);
  if (!account) return <p role="alert">请先在 StudyC 登录，再进入课堂。</p>;
  const response = await studyCRequest(requestHeaders, id, 'native-player');
  if (response.status === 403 || response.status === 404) notFound();
  if (!response.ok) return <p role="alert">课堂暂时无法载入，请返回 StudyC 重试。</p>;
  const payload = await response.json();
  const stageId = `studyc-${id}`;
  if (payload.sessionId !== id || payload.stage?.id !== stageId || !Array.isArray(payload.scenes)
      || payload.scenes.length !== 1 || payload.scenes[0]?.stageId !== stageId || typeof payload.nonce !== 'string') {
    throw new Error('Invalid StudyC native classroom');
  }
  const store = await getOwnerScopedDocumentStore(account.userId);
  const existing = await store.loadDocument(stageId);
  if (!existing) {
    try {
      await store.createDocument({ stage: payload.stage, scenes: payload.scenes, dslVersion: payload.dslVersion,
        outline: { outlines: [], generationComplete: true, createdAt: Date.now(), updatedAt: Date.now() } });
    } catch (error) {
      if (!isStageIdTakenError(error) || !(await store.loadDocument(stageId))) throw error;
    }
  } else {
    // Course content is immutable to the learner, but the reviewed bridge can
    // be upgraded. Preserve learner runtime/whiteboards while refreshing the
    // approved scenes, rather than pinning this session to stale adapter HTML.
    const projection = (scenes: typeof payload.scenes) => scenes.map((scene: { id: string; title: string; content: unknown; actions?: unknown }) => ({
      id: scene.id, title: scene.title, content: scene.content, actions: scene.actions ?? [],
    }));
    if (!isEqual(projection(existing.scenes), projection(payload.scenes))) {
      await store.saveDocument({ ...existing, stage: { ...existing.stage, ...payload.stage,
        ...(existing.stage.whiteboard ? { whiteboard: existing.stage.whiteboard } : {}) }, scenes: payload.scenes });
    }
  }
  return <StudyCClassroom sessionId={id} stageId={stageId} sceneId={payload.scenes[0].id}
    nonce={payload.nonce} parentOrigin={configuredOrigin('STUDYC_WEB_ORIGIN')} />;
}
