import { useEffect, useMemo, useRef, useState } from "react";
import { MessageCircle, RefreshCw, Send, X } from "lucide-react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { AuthApiError } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { useDraftGuard } from "../study/organization/useDraftGuard.ts";
import type { ClassroomResult, ClassroomSession } from "./course-market-api.ts";
export type AiChatSession = Pick<ClassroomSession, "id" | "version" | "status" | "delivery" | "messages"> & { currentStep: { id: string } | null };
export type AiChatResult = { session: { currentStep: { id: string } | null; delivery?: { source: string } | null; deliveries?: { source: string }[] }; receipt: { action: string } };
export interface AiChatProps<R extends AiChatResult = ClassroomResult> { session: AiChatSession; disabled: boolean; onSessionChanged: (result: R) => void; parseResult?: (value: unknown, expectedId?: string) => R; onBusyChange?: (busy: boolean) => void; questionPlaceholder?: string }
import { courseAiIsOutdated, courseAiIsPolling, createCourseAiApi, validCourseQuestionText, type CourseAiTurn } from "./course-ai-api.ts";
import { clearCourseAiDraft, clearCourseAiIntent, otherCourseAiDrafts, readCourseAiDraft, readCourseAiIntent, saveCourseAiDraft, saveCourseAiIntent, type CourseAiIntent } from "./course-ai-local.ts";
import "./course-ai.css";

const message = (error: unknown) => error instanceof Error ? error.message : "没有核对到这次 AI 操作的结果，原问题会保留。";
const labels: Record<CourseAiTurn["status"], string> = { queued: "问题已排队", running: "AI 正在整理讲解", succeeded: "讲解已准备好", failed: "这次讲解没有完成", cancelled: "这次生成已取消", interrupted: "上次生成中断了" };

export function RuntimeCourseAiChat<R extends AiChatResult = ClassroomResult>(props: AiChatProps<R>) {
  const { user } = useAuth();
  return <CourseAiChatContent key={`${user?.id}:${props.session.id}:${props.session.currentStep?.id}`} {...props} />;
}
function CourseAiChatContent<R extends AiChatResult>({ session, disabled, onSessionChanged, parseResult, onBusyChange, questionPlaceholder }: AiChatProps<R>) {
  const { request } = useAuth(), stepId = session.currentStep?.id ?? "";
  const api = useMemo(() => createCourseAiApi<R>(request, session.id, parseResult), [request, session.id, parseResult]);
  const [text, setText] = useState(() => readCourseAiDraft(session.id, stepId));
  const [pending, setPending] = useState(() => readCourseAiIntent(session.id));
  const [turns, setTurns] = useState<CourseAiTurn[]>([]), [available, setAvailable] = useState<boolean | null>(null), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [storageError, setStorageError] = useState(""), [revision, setRevision] = useState(0);
  useEffect(() => { onBusyChange?.(busy || !!pending); return () => onBusyChange?.(false); }, [busy, pending, onBusyChange]);
  const mounted = useRef(true), operation = useRef<AbortController | null>(null), readSequence = useRef(0), textRef = useRef(text); textRef.current = text;
  const sessionRef = useRef(session); sessionRef.current = session;
  useDraftGuard(text.trim().length > 0 || !!pending);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); readSequence.current++; }; }, []);
  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession(), sequence = ++readSequence.current;
    setLoading(true);
    api.list(controller.signal).then(result => { if (current() && mounted.current && sequence === readSequence.current && !controller.signal.aborted) { setAvailable(result.available); setTurns(result.items); } }).catch(e => { if (current() && mounted.current && !controller.signal.aborted) setError(message(e)); }).finally(() => { if (current() && mounted.current && !controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, revision, session.version]);
  const pollKey = turns.filter(courseAiIsPolling).map(t => `${t.id}:${t.status}`).sort().join(",");
  useEffect(() => {
    if (!pollKey) return;
    const controller = new AbortController(), current = captureStorageSession(); let live = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const sequence = ++readSequence.current;
      try { const result = await api.list(controller.signal); if (!live || !current() || !mounted.current || controller.signal.aborted || sequence !== readSequence.current) return; setAvailable(result.available); setTurns(result.items); if (result.items.some(courseAiIsPolling)) timer = setTimeout(poll, 1500); }
      catch (e) { if (live && current() && mounted.current && !controller.signal.aborted) setError(`暂时没有读到最新 AI 状态。${message(e)}`); }
    };
    timer = setTimeout(poll, 1200);
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [api, pollKey, revision, session.version]);
  function updateText(value: string) { setText(value); textRef.current = value; setStorageError(saveCourseAiDraft(session.id, stepId, value) ? "" : "浏览器暂未保存问题草稿。请先不要关闭页面；AI 请求尚未发送。"); }
  function upsert(turn: CourseAiTurn) { setTurns(values => [turn, ...values.filter(t => t.id !== turn.id)]); }
  async function run(intent: CourseAiIntent) {
    if (busy) return;
    const current = captureStorageSession(), controller = new AbortController(); operation.current = controller; readSequence.current++; setBusy(true); setError(""); setNotice("");
    try {
      if (intent.kind === "create") {
        const result = await api.create(intent.input, controller.signal); if (!current() || !mounted.current || controller.signal.aborted) return;
        upsert(result.turn); clearCourseAiDraft(session.id, intent.input.stepId, intent.input.text);
        if (intent.input.stepId === stepId && textRef.current === intent.input.text) { setText(""); textRef.current = ""; }
        setNotice("问题已保存。你可以继续左边的课程，讲解完成后再点开。");
      } else if (intent.kind === "retry") {
        const result = await api.retry(intent.turnId, intent.input, controller.signal); if (!current() || !mounted.current || controller.signal.aborted) return; upsert(result.turn); setNotice("已核对这次重试，下面会显示实际状态。");
      } else if (intent.kind === "cancel") {
        const turn = await api.cancel(intent.turnId, controller.signal); if (!current() || !mounted.current || controller.signal.aborted) return; upsert(turn); setNotice(turn.status === "cancelled" ? "这次 AI 生成已取消，原问题仍保留。" : "已读取这次生成的最新状态。");
      } else {
        const result = await api.apply(intent.turnId, controller.signal); if (!current() || !mounted.current || controller.signal.aborted) return;
        onSessionChanged(result); setTurns(values => values.map(t => t.id === intent.turnId ? { ...t, disposition: "applied" } : t));
        setNotice(result.session.currentStep?.id === stepId && (result.session.delivery?.source === "model" || result.session.deliveries?.some(d => d.source === "model")) ? "AI 讲解已加入上方。看完后，请点“这段我看到了”。" : "原来的交付操作已核对，课堂保留在最新位置。");
      }
      clearCourseAiIntent(intent); setPending(null); setRevision(v => v + 1);
    } catch (e) {
      if (!current() || !mounted.current || controller.signal.aborted) return;
      // Only a definite API rejection releases this request. A lost response or
      // malformed reply retains exactly the original key/body for reconciliation.
      if (e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408) { clearCourseAiIntent(intent); setPending(null); setRevision(v => v + 1); }
      setError(message(e));
    } finally { if (current() && mounted.current && !controller.signal.aborted) setBusy(false); }
  }
  function begin(intent: CourseAiIntent) {
    if (busy || pending) return;
    if (!saveCourseAiIntent(intent)) { setError("浏览器没能保留这次 AI 请求，暂未发送。请允许保存网站数据后再试。"); return; }
    setPending(intent); void run(intent);
  }
  function submit() {
    const current = sessionRef.current;
    if (disabled || !available || !current.currentStep || !validCourseQuestionText(text)) return;
    begin({ schema: 1, sessionId: session.id, kind: "create", input: { clientRequestId: crypto.randomUUID(), expectedVersion: current.version, stepId: current.currentStep.id, text } });
  }
  const hasRunning = turns.some(t => courseAiIsPolling(t) && !courseAiIsOutdated(t, session));
  const ordered = [...turns].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const currentTurns = ordered.filter(t => t.stepId === stepId), previousTurns = ordered.filter(t => t.stepId !== stepId);
  const olderDrafts = otherCourseAiDrafts(session.id, stepId);
  function turnView(turn: CourseAiTurn) {
    const outdated = courseAiIsOutdated(turn, session), applied = turn.disposition === "applied", inProgress = courseAiIsPolling(turn);
    return <article className={`cm-ai-turn ${outdated ? "is-outdated" : ""}`} key={turn.id}>
      <p className="cm-ai-question"><MessageCircle size={15} /><span>{turn.question}</span></p>
      <p className="cm-ai-turn-status" role="status">{applied ? "这次 AI 讲解已交付，受助记录会保留。" : outdated ? "题目或课堂状态已变化，这份讲解不会自动用于现在这一步。" : labels[turn.status]}</p>
      {!applied && !outdated && inProgress ? <small>可以继续左边学习，也可以取消等待。</small> : null}
      <div className="cm-ai-turn-actions">
        {!applied && !outdated && turn.status === "succeeded" ? <button className="btn btn-black" disabled={disabled || busy || !!pending} onClick={() => begin({ schema: 1, sessionId: session.id, kind: "apply", turnId: turn.id })}>看 AI 讲解</button> : null}
        {!applied && inProgress ? <button className="cm-text-button" disabled={busy || !!pending} onClick={() => begin({ schema: 1, sessionId: session.id, kind: "cancel", turnId: turn.id })}><X size={14} />取消这次生成</button> : null}
        {!applied && !outdated && available && ["failed", "cancelled", "interrupted"].includes(turn.status) ? <button className="btn" disabled={disabled || busy || !!pending} onClick={() => begin({ schema: 1, sessionId: session.id, kind: "retry", turnId: turn.id, input: { clientRequestId: crypto.randomUUID() } })}><RefreshCw size={14} />重试这次提问</button> : null}
      </div>
    </article>;
  }
  return <section className="cm-ai-chat" aria-label="AI 课程提问">
    <header><h3>问问小C</h3><span>AI 生成讲解</span></header>
    {loading ? <p className="cm-muted" role="status">正在读取 AI 提问状态…</p> : null}
    {available === false ? <p className="cm-ai-unavailable" role="status">{session.status !== "active" ? "先休息，继续课堂后再提问。原问题和学习位置会保留。" : session.delivery?.status === "issued" ? "先看完上方讲解，确认看到后再问小C。写下的问题会先保留。" : "AI 暂时不可用，标准讲解仍可正常学习。写下的问题可以先保留，稍后再试。"}</p> : null}
    {error ? <div className="cm-ai-error" role="alert"><p>{error}</p><button className="cm-text-button" onClick={() => { setError(""); setRevision(v => v + 1); }}>重新读取 AI 状态</button></div> : null}
    {storageError ? <p className="cm-ai-error" role="alert">{storageError}</p> : null}
    {notice ? <p className="cm-ai-notice" role="status">{notice}</p> : null}
    {pending ? <div className="cm-ai-pending" aria-label="核对原 AI 请求"><strong>{busy ? "正在核对这次操作…" : "这次 AI 操作的结果还没确认"}</strong>{pending.kind === "create" ? <p>原问题：{pending.input.text}</p> : null}<p>先核对原请求。重试会保留原问题和同一个请求编号，不会另建一次生成。</p><button className="btn" disabled={busy} onClick={() => void run(pending)}>{pending.kind === "apply" ? "核对并读取原讲解" : pending.kind === "cancel" ? "核对原取消操作" : "原样重试并核对"}</button></div> : null}
    <div className="cm-ai-turn-list">{currentTurns.map(turnView)}</div>
    {session.messages.filter(m => m.text !== session.delivery?.text && m.role === "assistant").map(m => <div className="cm-ai-past-message" key={m.id}><small>{m.source === "model" ? "之前的 AI 讲解" : "标准课程回应"}</small><p>{m.text}</p></div>)}
    <form onSubmit={e => { e.preventDefault(); submit(); }}>
      <label htmlFor="cm-ai-question">哪里没明白？也可以说说你的想法</label>
      <textarea id="cm-ai-question" value={text} maxLength={1000} disabled={busy || !!pending} onChange={e => updateText(e.target.value)} placeholder={questionPlaceholder ?? "比如：为什么不能只看大小？"} />
      <div><small>{hasRunning ? "AI 生成中，左边仍可继续。" : "围绕当前这一步提问。"}</small><button className="btn" disabled={disabled || busy || !!pending || !available || hasRunning || !validCourseQuestionText(text)}><Send size={15} />问小C</button></div>
    </form>
    {previousTurns.length ? <details className="cm-ai-history"><summary>之前步骤的问题（{previousTurns.length}）</summary>{previousTurns.map(turnView)}</details> : null}
    {olderDrafts.length ? <details className="cm-ai-old-drafts"><summary>之前步骤未发送的问题（{olderDrafts.length}）</summary>{olderDrafts.map(draft => <div key={draft.stepId}><small>本机问题草稿 · 未发送给 AI</small><p>{draft.text}</p></div>)}</details> : null}
  </section>;
}

export default function CourseAiChat(props: AiChatProps<ClassroomResult>) { return <RuntimeCourseAiChat {...props}/>; }
