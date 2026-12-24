import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { AuthApiError } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { useDraftGuard } from "../study/organization/useDraftGuard.ts";
import { createReviewedClassroomApi, type ReviewedAction, type ReviewedSession } from "./reviewed-classroom-api.ts";
import { readReviewedAction, saveReviewedAction, clearReviewedAction } from "./reviewed-classroom-local.ts";
import { activeDraft, activePracticeId, restoreNativeDraft as restoreReviewedDraft, saveNativeDraft as saveReviewedDraft, sameNativeDraft as sameDraft, backupNativeDraft as backupReviewedDraft } from "./native-practice-local.ts";
import { isNativeAiExposure, isNativeBeforeChat, isNativePracticeUpdated, isNativeRequestFinished, isNativeLessonAction, isNativeLessonDraft, isTrustedNativeEvent, NATIVE_LESSON_PROTOCOL, parseNativeLaunch, type NativeLaunch } from "./native-openmaic-protocol.ts";
import "./native-openmaic-classroom.css";

/** Host only: all classroom visuals/playback/chat run in the fork's actual ClassroomSurface. */
export default function NativeOpenMaicClassroom({ initial, onNavigate }: { initial: ReviewedSession; onNavigate: (path: string) => boolean }) {
  const { request } = useAuth(), api = useMemo(() => createReviewedClassroomApi(request), [request]);
  const restored = useMemo(() => restoreReviewedDraft(initial), [initial]);
  const [session, setSession] = useState(initial), state = useRef(initial);
  const restoredDirty = restored.edited || !sameDraft(restored.answer, activeDraft(initial).answer);
  const local = useRef(restored.answer), edited = useRef(restoredDirty);
  const [dirty, setDirty] = useState(restoredDirty);
  const [launch, setLaunch] = useState<NativeLaunch | null>(null), launchRef = useRef<NativeLaunch | null>(null);
  const [pending, setPending] = useState(() => readReviewedAction(initial.id)), pendingRef = useRef(pending);
  const [busy, setBusy] = useState(false), busyRef = useRef(false);
  const activeNativeRequest = useRef<string | null>(null), [modelBusy, setModelBusy] = useState(false), queuedNativeRefresh = useRef<MessageEvent | null>(null);
  const [error, setError] = useState(""), [conflict, setConflict] = useState<ReviewedSession | null>(restored.conflict ? initial : null);
  const [loaded, setLoaded] = useState(false), [reload, setReload] = useState(0);
  const [loadSlow, setLoadSlow] = useState(false), lessonReady = useRef(false), loadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frame = useRef<HTMLIFrameElement>(null), alive = useRef(true), abort = useRef<AbortController | null>(null);
  const lastRequest = useRef<string | undefined>(undefined);
  const guardDone = useDraftGuard(dirty || !!pending);
  state.current = session; pendingRef.current = pending; launchRef.current = launch;

  const push = useCallback((requestId?: string, problem?: string, blocked = !!pendingRef.current || !!activeNativeRequest.current) => {
    const l = launchRef.current;
    if (l) frame.current?.contentWindow?.postMessage({ protocol: NATIVE_LESSON_PROTOCOL, type: "studyc:lesson:state", sessionId: initial.id, nonce: l.nonce,
      session: state.current, requestId, error: problem, blocked, localDraft: edited.current && state.current.currentStep ? {
        stepId: state.current.currentStep.id, version: state.current.version, revision: activeDraft(state.current).revision, practiceId: activePracticeId(state.current), answer: local.current, edited: true,
      } : undefined }, new URL(l.url).origin);
  }, [initial.id]);
  function accept(next: ReviewedSession, confirmedAction?: ReviewedAction["action"]) {
    if (next.version < state.current.version) return;
    const previous = state.current;
    const confirmedSave = ["save_draft", "practice_save_draft"].includes(confirmedAction ?? "") && sameDraft(local.current, activeDraft(next).answer);
    const switched = next.currentStep?.id !== previous.currentStep?.id || activePracticeId(next) !== activePracticeId(previous);
    if (switched) {
      const restored = restoreReviewedDraft(next); local.current = restored.answer; edited.current = restored.edited || !sameDraft(restored.answer, activeDraft(next).answer);
      if (restored.conflict) setConflict(next);
    } else if (confirmedSave || !edited.current) { edited.current = false; local.current = activeDraft(next).answer; }
    setDirty(edited.current || !sameDraft(local.current, activeDraft(next).answer));
    state.current = next; setSession(next);
    if (next.currentStep && !saveReviewedDraft(next, local.current, edited.current)) throw Error("输入副本未能保存在这台设备，请先留在课堂。");
  }
  async function work(fn: (signal: AbortSignal, valid: () => boolean) => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    const owner = captureStorageSession(), controller = new AbortController(); abort.current = controller;
    const valid = () => owner() && alive.current && !controller.signal.aborted;
    try { await fn(controller.signal, valid); }
    catch (e) { if (valid()) { const message = e instanceof Error ? e.message : "课堂操作暂未确认。"; setError(message);
      // An interrupted request may already be committed. Leave the lesson
      // waiting until its durable command is recovered, rather than roll it back.
      if (!pendingRef.current) push(lastRequest.current, message);
    } }
    finally { busyRef.current = false; if (valid()) { setBusy(false); const queued = queuedNativeRefresh.current; queuedNativeRefresh.current = null; if (queued) queueMicrotask(() => handle.current(queued)); } }
  }
  async function send(input: ReviewedAction, signal: AbortSignal, valid: () => boolean, receiptOnly = false) {
    if (!saveReviewedAction(initial.id, input)) throw Error("操作副本未保存，请允许网站存储后重试。");
    pendingRef.current = input; setPending(input);
    try {
      const result = receiptOnly ? await api.receipt(initial.id, input, signal) : await api.act(initial.id, input, signal);
      if (!valid()) throw new DOMException("aborted", "AbortError");
      clearReviewedAction(initial.id, input); pendingRef.current = null; setPending(null); accept(result.session, input.action); return result.session;
    } catch (e) {
      if (valid() && !receiptOnly && e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.code !== "account_mismatch") {
        clearReviewedAction(initial.id, input); pendingRef.current = null; setPending(null);
        if (e.status === 409) { const latest = await api.load(initial.id, signal); if (valid()) setConflict(latest); }
      }
      throw e;
    }
  }
  const command = (action: ReviewedAction["action"], extra = {}) => ({ clientRequestId: crypto.randomUUID(), expectedVersion: state.current.version,
    stepId: state.current.currentStep!.id, action,
    ...(action.startsWith("practice_") ? { practiceId: state.current.practice!.id, draftRevision: state.current.practice!.draft.revision } : {}),
    ...(action === "select_practice" ? { practiceId: activePracticeId(state.current), draftRevision: state.current.practice?.draft.revision ?? null } : {}), ...extra }) as ReviewedAction;
  async function flush(signal: AbortSignal, valid: () => boolean) {
    if (edited.current || !sameDraft(local.current, activeDraft(state.current).answer)) {
      if (!(state.current.practice?.capabilities ?? state.current.capabilities).canSaveDraft) throw Error("请先恢复课堂，再保存输入。");
      await send(command(state.current.practice ? "practice_save_draft" : "save_draft", { draftRevision: activeDraft(state.current).revision, answer: local.current }), signal, valid);
    }
  }
  const handle = useRef<(event: MessageEvent) => void>(() => {});
  handle.current = event => {
    const l = launchRef.current, m = event.data;
    if (!l || !isTrustedNativeEvent(event, frame.current?.contentWindow, l)) return;
    if (m.type === "studyc:native:ready") { setLoaded(true); return; }
    if (m.type === "studyc:lesson:ready") {
      lessonReady.current = true; setLoadSlow(false); if (loadTimer.current) clearTimeout(loadTimer.current);
      setLoaded(true); push();
      if (edited.current && !pendingRef.current && !conflict && !busyRef.current && !activeNativeRequest.current && (state.current.practice?.capabilities ?? state.current.capabilities).canSaveDraft)
        void work(async (signal, valid) => { await flush(signal, valid); if (valid()) push(); });
      return;
    }
    if (isNativeLessonDraft(m)) {
      if (activeNativeRequest.current) { push(undefined, "老师正在处理，请稍等或取消后再修改。"); return; }
      // Synchronous account storage happens on every edit, before the iframe's
      // debounce/API call. A reload in that interval therefore keeps the input.
      if (m.stepId !== state.current.currentStep?.id || m.draftRevision !== activeDraft(state.current).revision || (m.practiceId ?? null) !== activePracticeId(state.current) || state.current.status !== "active") {
        push(undefined, "课堂位置已变化，请核对保存的输入。"); return;
      }
      local.current = m.answer; edited.current = true; setDirty(true);
      if (!saveReviewedDraft(state.current, m.answer, true)) setError("输入仍在本页，但浏览器未能保留副本。请保存后再离开。");
      return;
    }
    if (isNativeBeforeChat(m)) {
      // This request has its own correlation ID. Never replace lastRequest,
      // which may still identify an unresolved lesson mutation.
      const nativeWindow = frame.current!.contentWindow!;
      const reply = (problem?: string) => {
        if (!alive.current || frame.current?.contentWindow !== nativeWindow || launchRef.current?.nonce !== l.nonce) return;
        nativeWindow.postMessage({ protocol: NATIVE_LESSON_PROTOCOL, type: "studyc:native:chat-ready", sessionId: initial.id,
          nonce: l.nonce, requestId: m.requestId, ...(problem ? { error: problem } : {}) }, new URL(l.url).origin);
      };
      if (busyRef.current || pendingRef.current || conflict || activeNativeRequest.current) { reply("正在核对课堂的保存结果。请等保存完成，再发送问题。"); return; }
      if (state.current.status !== "active") { reply("请先继续课堂，再向老师提问。"); return; }
      void work(async (signal, valid) => {
        let problem: string | undefined, needsReconcile = false;
        push(undefined, undefined, true);
        try {
          const latest = await api.load(initial.id, signal);
          if (!valid()) return;
          if (edited.current && (latest.currentStep?.id !== state.current.currentStep?.id || activeDraft(latest).revision !== activeDraft(state.current).revision || activePracticeId(latest) !== activePracticeId(state.current))) {
            needsReconcile = true;
            setConflict(latest);
            throw Error("另一个页面更新了课堂。请先核对输入，再发送问题。");
          }
          accept(latest);
          if (latest.status !== "active" || (latest.practice?.deliveries ?? latest.deliveries).some(d => d.status === "issued"))
            throw Error(latest.status !== "active" ? "请先继续课堂，再向老师提问。" : "请先确认已显示的提示，再发送新问题。");
          await flush(signal, valid);
          if (!valid()) return;
          // The native AI can issue help independently. Read again so its
          // version/exposure cannot be omitted from the next frozen context.
          const verified = await api.load(initial.id, signal);
          if (!valid()) return;
          if (verified.version !== state.current.version) {
            needsReconcile = true;
            setConflict(verified);
            throw Error("课堂刚刚更新，请核对最新进度后再发送问题。");
          }
          accept(verified);
          if (edited.current || !sameDraft(local.current, activeDraft(verified).answer))
            throw Error("还有输入尚未确认保存，请稍后重新发送问题。");
          activeNativeRequest.current = m.requestId; setModelBusy(true);
          push(); // Lock the confirmed activity before the native request starts.
          reply();
        } catch (e) {
          if (!valid()) return;
          problem = e instanceof Error ? e.message : "当前输入还没有保存，请先核对后再发送问题。";
          setError(problem);
          reply(problem);
        } finally {
          if (valid()) push(undefined, problem, needsReconcile || !!pendingRef.current || !!activeNativeRequest.current);
        }
      });
      return;
    }
    if (isNativeRequestFinished(m)) {
      if (activeNativeRequest.current !== m.requestId) return;
      activeNativeRequest.current = null; setModelBusy(false); push(); return;
    }
    if (isNativePracticeUpdated(m)) {
      if (activeNativeRequest.current && activeNativeRequest.current !== m.requestId) return;
      if (busyRef.current) { queuedNativeRefresh.current = event; return; }
      if (pendingRef.current || conflict) return;
      void work(async (signal, valid) => {
        const latest = await api.load(initial.id, signal); if (!valid()) return;
        if (latest.version < m.sessionVersion) throw Error("新的练习还没有保存，请稍后重试。");
        accept(latest); push(m.requestId);
      });
      return;
    }
    if (isNativeAiExposure(m)) {
      if (activeNativeRequest.current && m.nativeRequestId !== activeNativeRequest.current) return;
      if (busyRef.current || pendingRef.current || conflict) return; // Native side retries until acknowledged.
      lastRequest.current = m.requestId;
      void work(async (signal, valid) => {
        const latest = await api.load(initial.id, signal); if (!valid()) return; accept(latest);
        const delivery = (latest.practice?.deliveries ?? latest.deliveries).find(d => d.id === m.deliveryId && d.source === "model");
        if (delivery?.status === "issued") await send(command(latest.practice ? "practice_ack_help" : "ack_help", { deliveryId: delivery.id }), signal, valid);
        if (valid()) push(m.requestId);
      });
      return;
    }
    if (!isNativeLessonAction(m)) return;
    if (busyRef.current || pendingRef.current || conflict || activeNativeRequest.current) { push(m.requestId, activeNativeRequest.current ? "老师正在处理这次请求，请稍等或先取消。" : "请先核对尚未保存的操作。"); return; }
    lastRequest.current = m.requestId;
    if (m.action === "leave") {
      if (!edited.current && !pendingRef.current) guardDone();
      if (!onNavigate("/platform/courses")) push(m.requestId);
      return;
    }
    const action = m.action;
    if (m.expectedVersion !== state.current.version || m.stepId !== state.current.currentStep?.id || m.draftRevision !== activeDraft(state.current).revision || (m.practiceId ?? null) !== activePracticeId(state.current)) {
      push(m.requestId, "课堂位置已变化，已恢复最新进度。"); return;
    }
    if (m.edited || !sameDraft(m.answer, activeDraft(state.current).answer)) {
      local.current = m.answer; edited.current = true; setDirty(true);
      if (!saveReviewedDraft(state.current, m.answer, true)) { push(m.requestId, "输入未保存，请允许网站存储。"); return; }
    }
    void work(async (signal, valid) => {
      if (action !== "resume" && action !== "ack_help" && action !== "practice_ack_help") await flush(signal, valid);
      if (!valid()) return;
      if (action !== "save_draft" && action !== "practice_save_draft") {
        if (action === "next" && (state.current.practice || !state.current.capabilities.canNext)) throw Error("请先提交当前答案，再继续。");
        await send(command(action, action === "submit" || action === "practice_submit" ? { draftRevision: activeDraft(state.current).revision, answer: local.current, adultHelp: m.adultHelp ?? "unknown" }
          : action === "ack_help" || action === "practice_ack_help" ? { deliveryId: m.deliveryId } : action === "select_practice" ? { direction: m.direction } : {}), signal, valid);
      }
      if (valid()) push(m.requestId);
    });
  };
  useEffect(() => {
    alive.current = true;
    const onMessage = (event: MessageEvent) => handle.current(event);
    window.addEventListener("message", onMessage);
    return () => { alive.current = false; abort.current?.abort(); if (loadTimer.current) clearTimeout(loadTimer.current); window.removeEventListener("message", onMessage); };
  }, []);
  useEffect(() => {
    const controller = new AbortController(), valid = captureStorageSession(); setError(""); setLoaded(false); setLoadSlow(false); setLaunch(null); lessonReady.current = false;
    if (loadTimer.current) clearTimeout(loadTimer.current);
    request<unknown>(`/v1/study/classroom-sessions/${initial.id}/native-player/launch`, { signal: controller.signal })
      .then(value => {
        if (!valid() || controller.signal.aborted) return;
        setLaunch(parseNativeLaunch(value, initial.id));
        // A stalled upstream might never fire iframe.onload. Only a lesson
        // handshake from this window can confirm that the activity is usable.
        loadTimer.current = setTimeout(() => {
          if (valid() && !controller.signal.aborted && !lessonReady.current) { setLoadSlow(true); setLoaded(true); }
        }, 20_000);
      })
      .catch(e => { if (valid() && !controller.signal.aborted) setError(e instanceof Error ? e.message : "课堂暂未启动。"); });
    return () => controller.abort();
  }, [request, initial.id, reload]);
  function adopt(keep: boolean) {
    if (!conflict || !backupReviewedDraft(state.current, local.current)) return;
    if (!keep || conflict.currentStep?.id !== state.current.currentStep?.id || activePracticeId(conflict) !== activePracticeId(state.current)) { local.current = activeDraft(conflict).answer; edited.current = false; }
    if (conflict.currentStep && !saveReviewedDraft(conflict, local.current, edited.current)) { setError("输入副本没有保存，暂不替换当前进度。"); return; }
    setDirty(edited.current || !sameDraft(local.current, activeDraft(conflict).answer));
    state.current = conflict; setSession(conflict); setConflict(null); setError(""); push(lastRequest.current);
  }
  return <section className="native-classroom" aria-label="StudyC 课堂">
    <header className="native-classroom-bar"><button onClick={() => { if (!edited.current && !pending) guardDone(); onNavigate("/platform/courses"); }}><ArrowLeft size={17}/>我的课程</button>
      <strong>StudyC <span>· {initial.title}</span></strong><span role="status">{modelBusy ? "老师正在处理…" : busy || pending ? "正在保存…" : edited.current ? "本机输入待保存" : session.status === "completed" ? "学习记录已保存" : "进度已保存"}</span>
    </header>
    {error ? <div className="native-classroom-notice" role="alert">{error}{!pending && !conflict ? <button onClick={() => setReload(n => n + 1)}><RotateCcw size={14}/>重新打开</button> : null}</div> : null}
    {pending ? <div className="native-classroom-notice"><span>正在核对上一次操作，请先留在这里。</span><button disabled={busy} onClick={() => void work(async (s, v) => { await send(pending, s, v, true); if (v()) push(lastRequest.current); })}>查询保存结果</button><button disabled={busy} onClick={() => void work(async (s, v) => { await send(pending, s, v); if (v()) push(lastRequest.current); })}>原样重试</button></div> : null}
    {conflict ? <div className="native-classroom-notice"><span>另一个页面更新了课堂。你的输入已保留。</span><button onClick={() => adopt(true)}>保留输入并同步</button><button onClick={() => adopt(false)}>采用服务器记录</button></div> : null}
    {loadSlow ? <div className="native-classroom-notice" role="status"><span>课堂仍在载入。可以查看下方播放器的提示，或重新打开。</span><button disabled={busy || !!pending} onClick={() => setReload(n => n + 1)}><RotateCcw size={14}/>重新打开课堂</button></div> : null}
    <div className="native-classroom-surface">
      {launch ? <iframe key={launch.url} ref={frame} src={launch.url} title="StudyC 互动课堂" allow="autoplay; fullscreen" referrerPolicy="no-referrer" /> : !error && <p role="status">正在连接课堂…</p>}
      {launch && !loaded ? <p className="native-classroom-loading" role="status">正在打开课堂画布…</p> : null}
      {pending || conflict ? <div className="native-classroom-fence" aria-label="请先核对保存结果"/> : null}
    </div>
  </section>;
}
