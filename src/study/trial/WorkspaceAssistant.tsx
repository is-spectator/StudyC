import { useEffect, useRef, useState } from 'react';
import type { MaterialSummary } from '../api';
import ChatPanel from '../chat/ChatPanel';

/** Sidebar and full-page chat share persisted thread and turn IDs. */
export default function WorkspaceAssistant({ studySetId, materials, materialId, materialsLoading, collapsed, onContinue, onClose, mobileOpen, threadId, onThreadChange }: {
  studySetId: string; materials: MaterialSummary[]; materialId?: string; materialsLoading: boolean; collapsed: boolean; mobileOpen: boolean;
  onContinue: (question: string, materialIds: string[], threadId?: string) => void; onClose: () => void;
  threadId?: string; onThreadChange: (threadId?: string) => void;
}) {
  const [ready, setReady] = useState(!materialsLoading);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { if (!materialsLoading) setReady(true); }, [materialsLoading]);
  useEffect(() => {
    if (!mobileOpen || collapsed) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('.chat-source-dialog')) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab' && !document.querySelector('.chat-source-dialog')) {
        const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input:not(:disabled), a[href]') ?? []).filter(item => item.offsetParent !== null);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus(); };
  }, [mobileOpen, collapsed, onClose]);
  return <aside ref={panel} role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen || undefined} className={`trial-assistant ${mobileOpen ? 'is-mobile-open' : ''} ${collapsed ? 'is-collapsed' : ''}`} aria-label="小C学习助手" aria-hidden={collapsed} inert={collapsed}>
    {!ready ? <p className="cloud-loading" role="status">正在读取学习资料…</p> : <ChatPanel compact studySetId={studySetId} threadId={threadId} materials={materials} focusedMaterialId={materialId} initialDraft={{question:'',materialIds:materialId ? materials.some(item => item.id === materialId) ? [materialId] : [] : materials.slice(0,1).map(item => item.id)}} onClose={onClose} onOpenFull={onContinue} onNavigate={target => { const id = target.split('/').at(-1); onThreadChange(id === 'new' ? undefined : id); return true; }}/>}
  </aside>;
}
