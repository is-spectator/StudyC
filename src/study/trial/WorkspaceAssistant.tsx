import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpen, ChevronDown, History, PanelRightClose, Plus } from 'lucide-react';
import type { MaterialSummary } from '../api';

export default function WorkspaceAssistant({ materials, materialId, materialsLoading, collapsed, onContinue, onClose, mobileOpen }: {
  materials: MaterialSummary[]; materialId?: string; materialsLoading: boolean; collapsed: boolean; mobileOpen: boolean;
  onContinue: (question: string, materialIds: string[]) => void; onClose: () => void;
}) {
  const [question, setQuestion] = useState('');
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const initialized = useRef(false);
  const selectionTouched = useRef(false);
  const previousMaterial = useRef(materialId);
  useEffect(() => {
    if (previousMaterial.current !== materialId) {
      initialized.current = false;
      selectionTouched.current = false;
      setSelected([]);
    }
    previousMaterial.current = materialId;
    // A temporary empty list during reload is not evidence that a selected
    // source was removed. Decide defaults only after this context has loaded.
    if (materialsLoading) return;
    if (!initialized.current && !selectionTouched.current) {
      setSelected(materialId
        ? materials.some(item => item.id === materialId) ? [materialId] : []
        : materials.slice(0, 1).map(item => item.id));
      initialized.current = true;
    } else setSelected(old => {
      const remaining = old.filter(id => materials.some(item => item.id === id));
      return remaining.length === old.length ? old : remaining;
    });
  }, [materialId, materials, materialsLoading]);
  useEffect(() => {
    if (!mobileOpen || collapsed) return;
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input:not(:disabled)') ?? []);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus(); };
  }, [mobileOpen, collapsed, onClose]);
  const currentMaterialMissing = !!materialId && !materialsLoading && !materials.some(item => item.id === materialId);
  const suggestions = ['这个学习集是关于什么的？', '帮我解释资料里的重点', '这些知识点之间有什么联系？'];
  return <aside ref={panel} role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen || undefined} className={`trial-assistant ${mobileOpen ? 'is-mobile-open' : ''} ${collapsed ? 'is-collapsed' : ''}`} aria-label="小C学习助手" aria-hidden={collapsed} inert={collapsed}>
    <header><button className="trial-assistant-history" onClick={() => onContinue('', [])}>聊天 <ChevronDown size={13}/></button><span/><button className="icon-button" title="新对话" aria-label="打开新对话" onClick={() => onContinue('', [])}><Plus size={18}/></button><button className="icon-button" aria-label="收起聊天" onClick={onClose}><PanelRightClose size={17}/></button></header>
    <div className="trial-assistant-welcome"><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/><h2>有什么可以帮你的吗？</h2><div>{suggestions.map((text, index) => <button key={text} onClick={() => { setQuestion(text); input.current?.focus(); }}><BookOpen size={15}/>{text}</button>)}<button className="trial-chat-history-link" onClick={() => onContinue('', [])}><History size={14}/>查看对话历史</button></div></div>
    <div className="trial-assistant-compose">
      {picking ? <fieldset><legend>选择资料（最多 5 份）</legend>{materials.map(item => <label key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={!selected.includes(item.id) && selected.length >= 5} onChange={event => {
        selectionTouched.current = true;
        initialized.current = true;
        const checked = event.target.checked;
        setSelected(old => checked ? old.includes(item.id) ? old : [...old, item.id] : old.filter(id => id !== item.id));
      }}/><span>{item.title}</span></label>)}{materialsLoading ? <p role="status">正在读取资料…</p> : !materials.length && !materialId ? <p>添加资料后，就能围绕内容提问。</p> : null}</fieldset> : null}
      <form onSubmit={event => { event.preventDefault(); if (question.trim()) onContinue(question.trim(), selected); }}><textarea ref={input} aria-label="向小C提问" value={question} onChange={event => setQuestion(event.target.value)} maxLength={2000} placeholder="向小C提问任何问题…" rows={3}/><div><button type="button" className="trial-source-picker" onClick={() => setPicking(value => !value)} aria-expanded={picking}><Plus size={16}/>{selected.length ? `${selected.length} 份资料` : '选择资料'}</button><button className="trial-assistant-send" disabled={!question.trim()} title="在聊天中继续" aria-label="在聊天中继续提问"><ArrowUp size={19}/></button></div></form>
      {currentMaterialMissing ? <small className="trial-assistant-source-notice" role="status">当前笔记未在已加载资料中，请在完整聊天中选择资料。</small> : null}
      <small>问题将在完整聊天中继续。</small>
    </div>
  </aside>;
}
