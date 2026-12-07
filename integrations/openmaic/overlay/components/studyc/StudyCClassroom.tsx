"use client";

import { useEffect } from 'react';
import { useSettingsStore } from '@/lib/store/settings';
import { ClassroomSurface } from '@/components/classroom/ClassroomSurface';
import './studyc-native.css';

interface Props { sessionId: string; stageId: string; sceneId: string; nonce: string; parentOrigin: string }
const PROTOCOL = 'studyc.openmaic.lesson.v1';
type Exposure = { sessionId: string; deliveryId: string; requestId: string; nativeRequestId?: string; practiceId?: string | null };
type PracticeUpdate = { sessionId: string; requestId: string; practiceId: string | null; sessionVersion: number };
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

/** Hosts the original classroom, not a reproduction of its UI or playback engine. */
export function StudyCClassroom({ sessionId, stageId, sceneId, nonce, parentOrigin }: Props) {
  useEffect(() => {
    const key = `studyc-native-visible-exposure:${sessionId}:${nonce}`;
    const pending = new Map<string, Exposure>();
    let currentLearningContext: string | undefined;
    let activeNativeRequest: string | null = null;
    let transition: PracticeUpdate | null = null;
    let latestSession: { version: number; currentStep?: { id: string } | null; draft: { revision: number; answer: unknown } } | null = null;
    const showNativeChat = () => { useSettingsStore.getState().setChatAreaCollapsed(false); useSettingsStore.getState().setChatAreaWidth(340); };
    const stopLayoutHydration = useSettingsStore.persist.onFinishHydration(showNativeChat);
    if (useSettingsStore.persist.hasHydrated()) showNativeChat();
    const validExposure = (value: unknown): value is Exposure => {
      const detail = value as Exposure | null;
      return !!detail && detail.sessionId === sessionId && uuid(detail.deliveryId) && uuid(detail.requestId)
        && (detail.nativeRequestId === undefined || uuid(detail.nativeRequestId))
        && (detail.practiceId == null || uuid(detail.practiceId));
    };
    try {
      const stored = JSON.parse(sessionStorage.getItem(key) ?? '[]');
      if (Array.isArray(stored)) for (const item of stored) if (validExposure(item)) pending.set(item.deliveryId, item);
    } catch { /* Current-page retry still works when browser storage is blocked. */ }
    const persist = () => {
      try { sessionStorage.setItem(key, JSON.stringify(Array.from(pending.values()))); } catch { /* retry in memory */ }
    };
    const frame = () => Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-studyc-scene-id]'))
      .find(item => item.dataset.studycSceneId === sceneId) ?? null;
    const sendParent = (value: unknown) => {
      if (window.parent !== window) window.parent.postMessage(value, parentOrigin);
    };
    const retryExposures = () => {
      for (const detail of pending.values()) sendParent({ protocol: PROTOCOL, type: 'studyc:native:ai-exposure', ...detail, nonce });
      if (transition) sendParent({ protocol: PROTOCOL, type: 'studyc:native:practice-updated', ...transition, nonce });
    };
    const receive = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object' || data.protocol !== PROTOCOL || data.sessionId !== sessionId || data.nonce !== nonce) return;
      const child = frame();
      if (event.source === window.parent && event.origin === parentOrigin && data.type === 'studyc:native:chat-ready' && uuid(data.requestId)) {
        window.dispatchEvent(new CustomEvent('studyc:native:chat-result', { detail: { requestId: data.requestId, error: data.error } }));
      } else if (event.source === window.parent && event.origin === parentOrigin && data.type === 'studyc:lesson:state') {
        latestSession = data.session;
        const nextContext = `${data.session?.status}:${data.session?.currentStep?.id ?? ''}:${data.session?.draft?.revision}:${data.session?.practice?.id ?? ''}:${data.session?.practice?.draft?.revision ?? ''}`;
        const ownTransition = transition && data.requestId === transition.requestId
          && (data.session?.practice?.id ?? null) === transition.practiceId && data.session?.version >= transition.sessionVersion;
        if (currentLearningContext !== undefined && currentLearningContext !== nextContext && !ownTransition) {
          window.dispatchEvent(new CustomEvent('studyc:native:step-changed'));
        }
        currentLearningContext = nextContext;
        if (ownTransition) transition = null;
        // Only server-backed parent state may clear a visible-exposure journal.
        if (Array.isArray(data.session?.deliveries)) {
          for (const item of [...data.session.deliveries, ...(data.session.practice?.deliveries ?? [])]) if (item.status === 'acknowledged') pending.delete(item.id);
          if (data.session.status === 'completed') pending.clear();
          persist();
        }
        child?.contentWindow?.postMessage(data, '*');
      } else if (child && event.source === child.contentWindow && event.origin === 'null'
          && ['studyc:lesson:ready', 'studyc:lesson:action', 'studyc:lesson:draft'].includes(data.type)) {
        sendParent(data);
      }
    };
    const exposure = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!validExposure(detail)) return;
      pending.set(detail.deliveryId, detail); persist(); retryExposures();
    };
    const beforeChat = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (uuid(detail?.requestId)) {
        activeNativeRequest = detail.requestId;
        sendParent({ protocol: PROTOCOL, type: 'studyc:native:before-chat', sessionId, nonce, requestId: detail.requestId });
      }
    };
    const practiceUpdated = (event: Event) => {
      const detail = (event as CustomEvent).detail as PracticeUpdate;
      if (detail?.sessionId !== sessionId || detail.requestId !== activeNativeRequest || !uuid(detail.requestId)
        || !(detail.practiceId === null || uuid(detail.practiceId)) || !Number.isSafeInteger(detail.sessionVersion)) return;
      transition = detail; retryExposures();
    };
    const requestFinished = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!uuid(detail?.requestId)) return;
      if (activeNativeRequest === detail.requestId) activeNativeRequest = null;
      sendParent({ protocol: PROTOCOL, type: 'studyc:native:request-finished', sessionId, nonce, requestId: detail.requestId });
    };
    const leave = () => {
      sendParent({ protocol: PROTOCOL, type: 'studyc:lesson:action', sessionId, nonce, requestId: crypto.randomUUID(),
        action: 'leave', expectedVersion: latestSession?.version ?? 1, stepId: latestSession?.currentStep?.id ?? null,
        draftRevision: latestSession?.draft.revision ?? 0, answer: latestSession?.draft.answer ?? null, edited: false });
    };
    window.addEventListener('studyc:native:practice-update', practiceUpdated);
    window.addEventListener('studyc:native:request-finished', requestFinished);
    window.addEventListener('studyc:native:leave', leave);
    window.addEventListener('studyc:native:before-chat', beforeChat);
    window.addEventListener('message', receive);
    window.addEventListener('studyc:native:visible-exposure', exposure);
    const timer = window.setInterval(retryExposures, 1000);
    retryExposures();
    sendParent({ protocol: PROTOCOL, type: 'studyc:native:ready', sessionId, nonce });
    return () => {
      if (activeNativeRequest) sendParent({ protocol: PROTOCOL, type: 'studyc:native:request-finished', sessionId, nonce, requestId: activeNativeRequest });
      window.removeEventListener('studyc:native:practice-update', practiceUpdated);
      window.removeEventListener('studyc:native:request-finished', requestFinished);
      stopLayoutHydration();
      window.clearInterval(timer);
      window.removeEventListener('studyc:native:leave', leave);
      window.removeEventListener('studyc:native:before-chat', beforeChat);
      window.removeEventListener('message', receive);
      window.removeEventListener('studyc:native:visible-exposure', exposure);
    };
  }, [sessionId, stageId, sceneId, nonce, parentOrigin]);
  return <div data-studyc-native-player="true" data-classroom-theme="studyc">
    <ClassroomSurface classroomId={stageId} variant="page" />
  </div>;
}
