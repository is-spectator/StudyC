import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, ChevronDown, FileText, History, LoaderCircle, MessageCircle, PanelRightClose, Plus, RefreshCw, Send, Square, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { AuthApiError } from '../../auth/api';
import type { MaterialSummary } from '../api';
import { registerStudyLeaveGuard } from '../navigation';
import { activeChatJob,chatStatusText,followChatEvents,type ChatExecution } from './state';
import './chat.css';
import './chat-pages.css';

type Citation = { sourceId: string; materialId: string; version: number; quote: string; start: number; end: number; page: number | null };
type SnapshotSource = { sourceId: string; materialId: string; version: number; title: string; body: string;retrieval?:{strategy:string;segments:{originalStart:number;originalEnd:number;contextStart:number;contextEnd:number}[]} };
type Job = {
  id: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'; errorCode: string | null;
  result: { answer: string; citations: Citation[]; insufficientEvidence: boolean } | null;
  inputSnapshot?: { sources: SnapshotSource[] };
  sources: { sourceId: string; materialId: string; version: number; title: string }[];
  attemptCount: number; attempts: { id: string; status: string }[];
  execution?:ChatExecution;
};
type Thread = { id: string; studySetId: string; title: string; createdAt: string; updatedAt: string };
type Turn = { id: string; threadId: string; sequence: number; question: string; jobId: string; createdAt: string; job: Job };
const active = activeChatJob;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '请求未完成，请重试。';
const rejectedWrite = (error: unknown) => error instanceof AuthApiError && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status);
const failures: Record<string, string> = {
  provider_rate_limited: '模型服务暂时限流，请稍后再试。', provider_timeout: '模型响应超时，可以重新生成。',
  invalid_citation: '这次回答的来源无法核验，未保存为有效回答。', invalid_output: '模型未返回有效回答，可以重试。',
  insufficient_evidence: '选中的资料不足以回答这个问题。', quota_exceeded: '今天的生成额度已用完。',
  config_changed: '模型配置已变化，请开启新一轮提问。', service_unavailable: '生成服务暂时不可用。',
  letta_stop_unconfirmed:'上次执行仍在核对停止状态，请稍后读取。',letta_previous_submission_reconciled:'上次执行已安全停止，可以重新生成。',letta_epoch_revoked:'学习偏好已清空，请重新提问。',letta_context_revoked:'本次执行已失效，请重新提问。',letta_lease_lost:'本次执行中断，可以重新生成。',letta_turn_timeout:'回答超时，可以重新生成。',letta_generation_failed:'这次回答未通过生成校验，可以重新生成。',
};
function checked<T>(value: T): T { if (!value || typeof value !== 'object') throw new Error('服务返回了无效的数据。'); return value; }

export default function ChatPanel({ studySetId, threadId, materials, onNavigate, initialDraft, onInitialDraftConsumed, compact = false, onClose, onOpenFull, focusedMaterialId }: {
  studySetId: string; threadId?: string; materials: MaterialSummary[]; onNavigate: (path: string) => boolean;
  initialDraft?: { question: string; materialIds: string[] };
  onInitialDraftConsumed?: () => void;
  compact?: boolean; onClose?: () => void;
  focusedMaterialId?: string;
  onOpenFull?: (question: string, materialIds: string[], threadId?: string) => void;
}) {
  const auth = useAuth();
  const base = `/v1/study/sets/${studySetId}/chat/threads`;
  const route = `/platform/studyset/${studySetId}/chat`;
  const [threads, setThreads] = useState<Thread[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const [streamRevision, setStreamRevision] = useState(0);
  const [draft, setDraft] = useState<{ turnId: string; attemptId: string; text: string } | null>(null);
  const [source, setSource] = useState<{ citation: Citation; snapshot?: SnapshotSource; title: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const epoch = useRef(0);
  const pending = useRef<{ clientRequestId: string; question: string; sources: { materialId: string; version: number }[]; language: 'zh-CN' } | null>(null);
  const creation = useRef<string | null>(null);
  const carriedDraft = useRef(initialDraft ?? null);
  const ownNavigation = useRef(false);
  const latestInteraction = useRef({busy:false,question:''});
  latestInteraction.current = {busy,question};
  const draftScope = useRef<string | null>(null);
  const retryRequest = useRef<{ turnId: string; clientRequestId: string } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const sourceDialog = useRef<HTMLElement>(null);
  const scope = `${auth.user?.id}:${studySetId}:${threadId ?? 'new'}`;
  useEffect(() => {
    const clear = registerStudyLeaveGuard(() => {
      if(ownNavigation.current) return true;
      if(pending.current || latestInteraction.current.busy) { setError('请先等当前操作结束，并核对尚未确认的提问。'); return false; }
      return !latestInteraction.current.question.trim() || confirm('有尚未发送的问题，确定离开聊天吗？');
    });
    const unload = (event:BeforeUnloadEvent) => { if(pending.current || latestInteraction.current.busy || latestInteraction.current.question.trim()){event.preventDefault();event.returnValue='';} };
    window.addEventListener('beforeunload',unload);
    return () => { clear();window.removeEventListener('beforeunload',unload); };
  }, []);
  useEffect(() => { if (focusedMaterialId) setSelected(materials.some(item => item.id === focusedMaterialId) ? [focusedMaterialId] : []); }, [focusedMaterialId]);

  useEffect(() => {
    ++epoch.current; setError(''); setSource(null); setDraft(null); pending.current = null;
    if (draftScope.current !== scope) { const incoming = carriedDraft.current; setQuestion(incoming?.question ?? ''); setSelected(incoming?.materialIds ?? []); carriedDraft.current = null; draftScope.current = scope; if (incoming) onInitialDraftConsumed?.(); }
    setTurns([]); setBusy(false); retryRequest.current = null; creation.current = null;
    return () => { ++epoch.current; };
  }, [scope, onInitialDraftConsumed]);
  useEffect(() => {
    if (!source) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = sourceDialog.current;
    dialog?.querySelector<HTMLElement>('button')?.focus();
    dialog?.querySelector('mark')?.scrollIntoView({ block: 'center' });
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setSource(null); }
      if (event.key === 'Tab' && dialog) {
        const elements = Array.from(dialog.querySelectorAll<HTMLElement>('button, a[href], [tabindex="0"]'));
        const first = elements[0], last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus(); };
  }, [source]);
  useEffect(() => {
    const abort = new AbortController(), started = epoch.current;
    setLoading(true); setError('');
    void Promise.all([
      auth.request<{ items: Thread[] }>(base, { signal: abort.signal }),
      threadId ? auth.request<{ thread: Thread; turns: Turn[] }>(`${base}/${threadId}`, { signal: abort.signal }) : Promise.resolve(null),
    ]).then(([list, detail]) => {
      if (abort.signal.aborted || started !== epoch.current) return;
      if (!Array.isArray(list.items) || detail && !Array.isArray(detail.turns)) throw new Error('对话记录格式不正确。');
      setThreads(list.items); setTurns(detail?.turns ?? []);
    }).catch(reason => { if (!abort.signal.aborted && started === epoch.current) setError(errorMessage(reason)); })
      .finally(() => { if (!abort.signal.aborted && started === epoch.current) setLoading(false); });
    return () => abort.abort();
  }, [auth.request, base, threadId, revision]);

  const running = turns.find(turn => active(turn.job));
  useEffect(() => {
    if (loading || !running || !threadId) return;
    const abort = new AbortController(), started = epoch.current, turnId = running.id;
    setDraft(null);
    void followChatEvents(auth.request,`${base}/${threadId}/messages/${turnId}/events?after=0`, {
      signal: abort.signal,
      onEvent: event => {
        if (started !== epoch.current || abort.signal.aborted) return;
        const data = checked(event.data) as Record<string, unknown>;
        if (event.event === 'progress' && typeof data.text === 'string' && data.text.length <= 32_768 && typeof data.attemptId === 'string') {
          setDraft({ turnId, attemptId: data.attemptId, text: data.text });
        } else if (event.event === 'job' && data.job && typeof data.job === 'object') {
          const job = data.job as Job;
          if (job.id !== running.jobId || !['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.status)) throw new Error('任务状态无法确认。');
          setTurns(old => old.map(turn => turn.id === turnId ? { ...turn, job } : turn));
          if (!active(job)) setDraft(null);
        } else if (event.event === 'error') throw new Error('回答连接暂时中断，请重新连接查看。');
      },
    }).catch(reason => {
      if (!abort.signal.aborted && started === epoch.current) setError(errorMessage(reason));
    });
    return () => abort.abort();
  }, [auth.request, base, threadId, running?.id, streamRevision, loading]);

  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [turns.length, draft?.text]);
  const updateTurn = useCallback((turn: Turn) => setTurns(old => old.some(item => item.id === turn.id) ? old.map(item => item.id === turn.id ? turn : item) : [...old, turn]), []);
  const startThread = async () => {
    if (busy) return;
    const started = epoch.current; setBusy(true); setError('');
    creation.current ??= crypto.randomUUID();
    try {
      const data = await auth.request<{ thread: Thread }>(base, { method: 'POST', body: { clientRequestId: creation.current } });
      if (started !== epoch.current) return;
      creation.current = null; carriedDraft.current = {question, materialIds:selected}; ownNavigation.current=true; try { onNavigate(`${route}/${data.thread.id}`); } finally { ownNavigation.current=false; }
    } catch (reason) { if (started === epoch.current) { if (rejectedWrite(reason)) creation.current = null; setError(errorMessage(reason)); } }
    finally { if (started === epoch.current) setBusy(false); }
  };
  const send = async () => {
    if (busy || running || !threadId || !question.trim() || !selected.length) return;
    const sources = materials.filter(item => selected.includes(item.id)).map(item => ({ materialId: item.id, version: item.version }));
    if (sources.length !== selected.length) { setError('资料列表已变化，请重新选择。'); return; }
    const next = { question: question.trim(), sources, language: 'zh-CN' as const };
    if (pending.current && JSON.stringify({ ...pending.current, clientRequestId: undefined }) !== JSON.stringify(next)) {
      setError('上一条提问的结果尚未确认，请先刷新对话，核对是否已经提交。'); return;
    }
    pending.current ??= { clientRequestId: crypto.randomUUID(), ...next };
    const started = epoch.current; setBusy(true); setError('');
    try {
      const data = await auth.request<{ turn: Turn }>(`${base}/${threadId}/messages`, { method: 'POST', body: pending.current });
      if (started !== epoch.current) return;
      updateTurn(data.turn); pending.current = null; setQuestion(''); setStreamRevision(value => value + 1);
    } catch (reason) { if (started === epoch.current) { if (rejectedWrite(reason)) pending.current = null; setError(errorMessage(reason)); } }
    finally { if (started === epoch.current) setBusy(false); }
  };
  const confirmPending = async () => {
    if (busy || !pending.current || !threadId) return;
    const intent = pending.current, started = epoch.current; setBusy(true); setError('');
    try {
      const data = await auth.request<{ turn: Turn }>(`${base}/${threadId}/messages`, { method: 'POST', body: intent });
      if (started !== epoch.current) return;
      updateTurn(data.turn); pending.current = null;
      setQuestion(value => value.trim() === intent.question ? '' : value); setStreamRevision(value => value + 1);
    } catch (reason) { if (started === epoch.current) { if (rejectedWrite(reason)) pending.current = null; setError(errorMessage(reason)); } }
    finally { if (started === epoch.current) setBusy(false); }
  };
  const act = async (turn: Turn, action: 'stop' | 'retry') => {
    if (busy) return;
    const started = epoch.current; setBusy(true); setError('');
    if (action === 'retry' && retryRequest.current?.turnId !== turn.id) retryRequest.current = { turnId: turn.id, clientRequestId: crypto.randomUUID() };
    try {
      const data = await auth.request<{ turn: Turn }>(`${base}/${threadId}/messages/${turn.id}/${action}`, { method: 'POST', body: action === 'retry' ? { clientRequestId: retryRequest.current!.clientRequestId } : {} });
      if (started === epoch.current) { updateTurn(data.turn); retryRequest.current = null; setStreamRevision(value => value + 1); }
    } catch (reason) { if (started === epoch.current) setError(errorMessage(reason)); }
    finally { if (started === epoch.current) setBusy(false); }
  };

  const composer = <div className="chat-compose">
    {showSources ? <fieldset disabled={busy || !!running || !!pending.current}><legend>选择本轮资料（最多 5 份）</legend><div className="chat-source-list">{materials.map(item => <label key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={!selected.includes(item.id) && selected.length >= 5} onChange={event => setSelected(old => event.target.checked ? [...old, item.id] : old.filter(id => id !== item.id))}/><span>{item.title}<small>v{item.version}</small></span></label>)}</div>{!materials.length ? <p>请先添加文本或 PDF 资料。</p> : null}</fieldset> : null}
    <form onSubmit={event => { event.preventDefault(); if (threadId) void send(); else void startThread(); }}>
      <label className="sr-only" htmlFor={compact ? 'side-chat-question' : 'chat-question'}>向小C提问</label><textarea id={compact ? 'side-chat-question' : 'chat-question'} placeholder="向小C提问任何问题…" maxLength={2000} value={question} disabled={busy || !!running || !!pending.current} onChange={event => setQuestion(event.target.value)}/>
      <div className="chat-compose-actions"><button type="button" className="trial-source-picker" aria-expanded={showSources} onClick={() => setShowSources(value => !value)}><Plus size={16}/>{selected.length ? `${selected.length} 份资料` : '选择资料'}</button><button className="chat-send-button" aria-label={threadId ? '发送问题' : '开始一个对话'} disabled={busy || !!running || !!pending.current || !!threadId && (!question.trim() || !selected.length)}>{threadId ? <Send size={17}/> : <><Plus size={16}/><span>开始对话</span></>}</button></div>
    </form>
  </div>;
  return <div className={`cloud-page chat-page source-chat ${compact ? 'is-compact' : ''}`}>
    <header className="source-chat-toolbar"><button disabled={busy || !!pending.current} onClick={() => setShowHistory(value => !value)} aria-expanded={showHistory}><History size={16}/>{compact ? '聊天' : '对话历史'}<ChevronDown size={13}/></button><span/>{compact && onOpenFull ? <button aria-label="在完整聊天中打开" disabled={busy || !!pending.current} onClick={() => { ownNavigation.current=true; try { onOpenFull(question, selected, threadId); } finally { ownNavigation.current=false; } }}><ArrowUpRight size={17}/></button> : null}<button aria-label="新对话" disabled={busy || !!running || !!pending.current} onClick={() => { if (threadId) onNavigate(`${route}/new`); else { setQuestion(''); setSelected([]); } setShowHistory(false); }}><Plus size={18}/></button>{onClose ? <button aria-label="收起聊天" onClick={onClose}><PanelRightClose size={17}/></button> : null}</header>
    <div className="chat-layout">
      {showHistory ? <aside className="chat-history" aria-label="对话历史"><h2>对话历史</h2>{threads.map(item => <button key={item.id} disabled={busy || !!pending.current} className={item.id === threadId ? 'selected' : ''} onClick={() => { onNavigate(`${route}/${item.id}`); setShowHistory(false); }}><MessageCircle size={15} /><span>{item.title}<small>{new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(item.createdAt))}</small></span></button>)}{!loading && !threads.length ? <p>新的问题，从这里开始。</p> : null}</aside> : null}
      <section className="chat-conversation" aria-label="资料问答">
        {error ? <div className="cloud-error" role="alert"><p>{error}</p>{pending.current ? <button className="btn" disabled={busy} onClick={() => void confirmPending()}>核对上次提问</button> : <button className="btn" onClick={() => { setRevision(value => value + 1); setStreamRevision(value => value + 1); }}>重新连接</button>}</div> : null}
        {loading ? <div className="cloud-loading" role="status"><LoaderCircle size={18} />正在读取对话…</div> : null}
        {!loading && !threadId ? <div className="chat-welcome"><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C"/><h1>有什么可以帮你的吗？</h1><div className="source-chat-suggestions">{['这个学习集是关于什么的？', '帮我解释资料里的重点', '这些知识点之间有什么联系？'].map(text => <button key={text} onClick={() => { setQuestion(text); document.getElementById(compact ? 'side-chat-question' : 'chat-question')?.focus(); }}><BookOpen size={15}/>{text}</button>)}</div></div> : null}
        {threadId ? <>
          <div className="chat-turns" aria-live="polite">
            {!loading && !turns.length ? <div className="chat-welcome compact"><BookOpen size={30} /><p>可以问一个概念、比较两段内容，或让小C解释重点。</p></div> : null}
            {turns.map(turn => <article key={turn.id} className="chat-turn">
              <div className="chat-question"><span>你</span><p>{turn.question}</p></div>
              <div className="chat-answer"><img src="/assets/studyc/xiaoc-avatar.svg" alt="小C" /><div>
                {turn.job.status === 'succeeded' && turn.job.result ? <><p className="chat-answer-text">{turn.job.result.answer}</p>{turn.job.result.insufficientEvidence ? <small>资料不足 · 可以补充内容后再问</small> : null}{turn.job.inputSnapshot?.sources.some(s=>s.retrieval)?<small className="chat-range-note">本轮使用检索出的部分原文片段</small>:null}<div className="chat-citations">{turn.job.result.citations.map((citation, index) => {
                  const snapshot = turn.job.inputSnapshot?.sources.find(item => item.sourceId === citation.sourceId);
                  const title = snapshot?.title ?? turn.job.sources.find(item => item.sourceId === citation.sourceId)?.title ?? '引用资料';
                  return <button key={`${citation.sourceId}:${citation.start}`} onClick={() => setSource({ citation, snapshot, title })}><FileText size={12} />{index + 1}. {title}{citation.page ? ` · 第 ${citation.page} 页` : ''} · v{citation.version}</button>;
                })}</div></> : active(turn.job) ? turn.job.status === 'cancelled'||turn.job.execution?.phase==='recovering' ? <p role="status">{chatStatusText(turn.job)}</p> : <><p className="chat-answer-text">{draft?.turnId === turn.id && draft.text ? draft.text : chatStatusText(turn.job)}</p><small>生成中 · 引用核验完成后保存回答</small><button className="chat-text-button" disabled={busy} onClick={() => void act(turn, 'stop')}><Square size={12} />停止生成</button></> : <><p>{turn.job.status === 'cancelled' ? '这次生成已停止。' : turn.job.status === 'interrupted' ? '上一次生成中断，可以明确重试。' : failures[turn.job.errorCode ?? ''] ?? '这次回答未能完成，请稍后重试。'}</p>{turn.job.attemptCount < 3 && turns.at(-1)?.id === turn.id ? <button className="chat-text-button" disabled={busy || !!running || !!pending.current} onClick={() => void act(turn, 'retry')}><RefreshCw size={13} />重新生成</button> : <small>{turn.job.attemptCount >= 3 ? '已达到重试次数，请重新提问。' : '可在下方继续提问。'}</small>}</>}
                <small className="chat-source-meta">使用 {turn.job.sources.map(item => `${item.title} v${item.version}`).join('、')}</small>
              </div></div>
            </article>)}<div ref={bottom} />
          </div>
        </> : null}
        {composer}
      </section>
    </div>
    {source ? <div className="chat-source-backdrop" onClick={() => setSource(null)}><section ref={sourceDialog} role="dialog" aria-modal="true" aria-labelledby="chat-source-title" className="chat-source-dialog" onClick={event => event.stopPropagation()}><header><div><small>生成时的资料快照 · v{source.citation.version}{source.citation.page ? ` · 第 ${source.citation.page} 页` : ''}</small><h2 id="chat-source-title">{source.title}</h2></div><button className="icon-button" aria-label="关闭引用" onClick={() => setSource(null)}><X /></button></header><blockquote>{source.citation.quote}</blockquote>{source.snapshot?.retrieval?<><p className="cloud-field-hint">本轮使用部分原文片段，引用位置按原资料保留。</p><pre><mark>{source.citation.quote}</mark></pre></>:source.snapshot ? <pre>{source.snapshot.body.slice(0, source.citation.start)}<mark>{source.snapshot.body.slice(source.citation.start, source.citation.end)}</mark>{source.snapshot.body.slice(source.citation.end)}</pre> : null}<a className="btn" href={`/platform/studyset/${studySetId}/material/${source.citation.materialId}`}>查看当前资料</a></section></div> : null}
  </div>;
}
