import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Check, Coffee, HelpCircle, Pause, Play, RefreshCw, Send, Volume2, X } from "lucide-react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { AuthApiError } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { useDraftGuard } from "../study/organization/useDraftGuard.ts";
import { createCourseMarketApi, isMarketCourseId, type ClassroomAction, type ClassroomActionName, type ClassroomAdultHelp, type ClassroomResult, type ClassroomSession, type ClassroomUnansweredAnswer, type CourseAnswer } from "./course-market-api.ts";
import { answerDescription, answerEqual, backupClassroomDraft, clearClassroomAction, otherClassroomDrafts, readClassroomAction, readClassroomBackup, restoredClassroomDraft, saveClassroomAction, saveClassroomDraft } from "./course-market-local.ts";
import CourseMarketAnswer from "./course-market-answer.tsx";
import { answerFitsStep, courseHelpChunks, instructionPages, reconcileClassroomAnswer } from "./course-market-interaction.ts";
import { useCourseSpeech } from "./course-market-speech.ts";
import "./course-market.css";

export interface CourseAiChatSlotProps { session: ClassroomSession; disabled: boolean; onSessionChanged: (result: ClassroomResult) => void }
export interface CourseClassroomProps { sessionId: string; onNavigate: (path: string) => boolean; renderAiChat?: (props: CourseAiChatSlotProps) => ReactNode }
const message = (e: unknown) => e instanceof Error ? e.message : "没有确认这次操作是否完成，请核对原请求。";
const helpLabels = { I: "未记录本题内提示", P: "看过提示", E: "看过讲解", unknown: "帮助情况待核对" };
function childAnswerText(session: ClassroomSession, answer: CourseAnswer | ClassroomUnansweredAnswer | null) {
  if (answer?.kind === "choice" && session.currentStep?.interaction?.kind === "choice") return session.currentStep.interaction.options.find(o => o.id === answer.choiceId)?.label ?? answerDescription(answer);
  if (answer?.kind === "selection") return answer.objectIds.map(id => session.currentStep?.visual?.groups.flatMap(g => g.objects).find(o => o.id === id)?.label ?? id).join("、") || "没有选中物品";
  return answerDescription(answer);
}
export default function CourseClassroom(props: CourseClassroomProps) { const { user } = useAuth(); return <CourseClassroomContent key={`${user?.id}:${props.sessionId}`} {...props} />; }
function CourseClassroomContent({ sessionId, onNavigate, renderAiChat }: CourseClassroomProps) {
  const { request, user } = useAuth(); const api = useMemo(() => createCourseMarketApi(request), [request]);
  const [session, setSession] = useState<ClassroomSession | null>(null), [answer, setAnswer] = useState<CourseAnswer | null>(null), [baseline, setBaseline] = useState<CourseAnswer | null>(null);
  const [pending, setPending] = useState<ClassroomAction | null>(() => readClassroomAction(sessionId));
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(""), [storageError, setStorageError] = useState(""), [conflict, setConflict] = useState(false), [latest, setLatest] = useState<ClassroomSession | null>(null), [reload, setReload] = useState(0);
  const [adultHelp,setAdultHelp]=useState<ClassroomAdultHelp>("unknown");
  useEffect(()=>setAdultHelp("unknown"),[session?.currentStep?.id]);
  const [chat, setChat] = useState(""), [reading, setReading] = useState({ id: "", page: 0 }), [backup, setBackup] = useState(() => readClassroomBackup(sessionId));
  const [instructionReading, setInstructionReading] = useState({ id: "", page: 0 });
  const active = useRef<AbortController | null>(null), mounted = useRef(true), title = useRef<HTMLHeadingElement>(null), deliveryBody = useRef<HTMLDivElement>(null);
  const classroomRoot = useRef<HTMLElement | null>(null);
  const currentSession = useRef(session), currentAnswer = useRef(answer), currentBaseline = useRef(baseline); currentSession.current = session; currentAnswer.current = answer; currentBaseline.current = baseline;
  const dirty = !answerEqual(answer, baseline); const leaveSaved = useDraftGuard(dirty || !!pending);
  const step = session?.currentStep ?? null, blocked = busy || !!pending || conflict || session?.status !== "active";
  const speech = useCourseSpeech(`${user?.id}:${sessionId}:${step?.id ?? "end"}`);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; active.current?.abort(); }; }, []);
  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession(); setLoading(true); setError("");
    api.load(sessionId, controller.signal).then(value => {
      if (!current() || controller.signal.aborted) return;
      const restored = restoredClassroomDraft(value); setSession(value); setAnswer(restored.answer); setBaseline(value.draft); setConflict(restored.conflict); setLatest(restored.conflict ? value : null); setPending(readClassroomAction(sessionId)); setBackup(readClassroomBackup(sessionId));
    }).catch(e => { if (!controller.signal.aborted && current()) setError(message(e)); }).finally(() => { if (!controller.signal.aborted && current()) setLoading(false); });
    return () => controller.abort();
  }, [api, sessionId, reload, user?.id]);
  useEffect(() => { if (!loading && title.current) { title.current.focus({ preventScroll: true }); classroomRoot.current?.scrollIntoView({ block: "start", behavior: "instant" }); } }, [step?.id, loading]);
  function change(value: CourseAnswer | null) {
    if (!session || !step || blocked) return; setAnswer(value); currentAnswer.current = value;
    setStorageError(saveClassroomDraft(session.id, step.id, session.version, value, baseline) ? "" : "浏览器未保存草稿。请留在此页，点“休息并保存”把作答存到课堂记录。");
  }
  function accept(result: ClassroomResult) {
    const previous = currentSession.current, local = currentAnswer.current, next = result.session;
    // The receipt can refer to an older operation, while session is the latest
    // projection. Keep an explicitly preserved local draft on the same step.
    const reconciled = reconcileClassroomAnswer(previous, next, local, currentBaseline.current, result.receipt.sessionVersion), nextAnswer = reconciled.answer;
    setSession(next); currentSession.current = next; setAnswer(nextAnswer); currentAnswer.current = nextAnswer; setBaseline(next.draft); currentBaseline.current = next.draft; setConflict(reconciled.conflict); setLatest(reconciled.conflict ? next : null);
    if (next.currentStep) setStorageError(saveClassroomDraft(next.id, next.currentStep.id, next.version, nextAnswer, next.draft) ? "" : "本机草稿保存失败。已确认的课堂操作仍在服务器，当前输入请先不要关闭。");
  }
  async function transmit(input: ClassroomAction, receiptOnly = false) {
    if (busy) return; setBusy(true); setError(""); const current = captureStorageSession(), controller = new AbortController(); active.current = controller;
    try {
      const result = receiptOnly ? await api.receipt(sessionId, input, controller.signal) : await api.act(sessionId, input, controller.signal);
      if (!current() || controller.signal.aborted || !mounted.current) return;
      clearClassroomAction(sessionId, input); setPending(null); accept(result); if (input.action === "ask") setChat("");
    } catch (e) {
      if (!current() || controller.signal.aborted || !mounted.current) return;
      if (e instanceof AuthApiError && e.status === 409 && e.code !== "account_mismatch" && !receiptOnly) {
        clearClassroomAction(sessionId, input); setPending(null);
        try { const value = await api.load(sessionId, controller.signal); if (!current() || controller.signal.aborted) return; setLatest(value); setConflict(true); } catch { /* Preserve local answer and request error. */ }
      } else if (e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.code !== "account_mismatch" && !receiptOnly) { clearClassroomAction(sessionId, input); setPending(null); }
      setError(receiptOnly && e instanceof AuthApiError && e.status === 404 ? "暂时没查到原操作的回执，这不等于操作一定失败。可以用同一个请求重试。" : message(e));
    } finally { if (current() && !controller.signal.aborted && mounted.current) setBusy(false); }
  }
  function act(action: ClassroomActionName, extra: Record<string, unknown> = {}) {
    if (!session || !step || busy || pending || conflict) return;
    const input = { clientRequestId: crypto.randomUUID(), expectedVersion: session.version, stepId: step.id, action, ...extra } as ClassroomAction;
    if (!saveClassroomAction(sessionId, input)) { setError("浏览器没能保留这次请求。暂未发送，请允许保存网站数据后再试。"); return; }
    setPending(input); void transmit(input);
  }
  function adopt(keep: boolean) {
    if (!latest) return;
    const oldStepId = session?.currentStep?.id, sameStep = oldStepId === latest.currentStep?.id;
    if ((!keep || !sameStep) && oldStepId && !backupClassroomDraft(sessionId, oldStepId, answer)) { setError("本机未能保留原草稿副本，暂不替换。可以先抄下作答或释放浏览器空间。"); return; }
    const value = keep && sameStep ? answer : latest.draft;
    if (latest.currentStep && !saveClassroomDraft(sessionId, latest.currentStep.id, latest.version, value, latest.draft)) { setError("草稿未能安全保存，暂不切换课堂状态。"); return; }
    setSession(latest); currentSession.current = latest; setAnswer(value); currentAnswer.current = value; setBaseline(latest.draft); currentBaseline.current = latest.draft; setConflict(false); setLatest(null); setError(""); setBackup(readClassroomBackup(sessionId));
  }
  const pages = step ? instructionPages(step) : [], instructionPage = instructionReading.id === step?.id ? Math.min(instructionReading.page, pages.length - 1) : 0;
  const instructionChunked = pages.length > 1, instructionText = pages[instructionPage] ?? "", lastInstructionPage = !instructionChunked || instructionPage === pages.length - 1;
  const delivery = session?.delivery, instructionDelivery = step?.phase === "instruction" && delivery?.helpId === `${step.id}:instruction`;
  const chunks = instructionDelivery ? pages : delivery ? courseHelpChunks(delivery.text) : [], page = instructionDelivery ? instructionPage : reading.id === delivery?.id ? reading.page : 0, chunked = session?.preferences.density === "one_action" && chunks.length > 1, visibleText = chunked ? chunks[Math.min(page, chunks.length - 1)] : delivery?.text;
  const lastPage = !chunked || page >= chunks.length - 1;
  function showHelpPage(page: number) { if (instructionDelivery && step) setInstructionReading({ id: step.id, page }); else if (delivery) setReading({ id: delivery.id, page }); }
  const oldDrafts = session ? otherClassroomDrafts(sessionId, step?.id ?? null) : [];
  function back() { if (!session) return onNavigate("/platform/market"); if (!dirty && !pending) leaveSaved(); onNavigate(isMarketCourseId(session.courseId) ? `/platform/market/${session.courseId}` : "/platform/courses"); }
  return <section ref={classroomRoot} className="cm-classroom" aria-label="自主学习课堂">
    <header className="cm-classroom-header"><button className="btn" onClick={back}><ArrowLeft size={16} />返回课程</button><div><span>StudyC 课堂</span><strong>{session?.title ?? "正在读取课堂"}</strong></div>{session ? <span className="cm-step-count">{session.status === "completed" ? "本次结束" : `第 ${session.stepIndex + 1} / ${session.stepCount} 步`}</span> : null}</header>
    {loading ? <p className="cm-loading" role="status">正在找回你的课堂…</p> : null}
    {error ? <div className="cm-alert" role="alert"><p>{error}</p>{!session && !loading ? <button className="btn" onClick={() => setReload(v => v + 1)}><RefreshCw size={15} />重新读取课堂</button> : null}</div> : null}
    {storageError ? <p className="cm-alert" role="alert">{storageError}</p> : null}
    {pending ? <section className="cm-pending" aria-label="核对原操作"><strong>{busy ? "正在确认这次操作…" : "这次操作还没有核对完成"}</strong><p>作答仍保留。先核对原请求，再继续；不会重复记作一次新尝试。</p><div><button className="btn" disabled={busy} onClick={() => void transmit(pending, true)}>只查询原操作</button><button className="btn" disabled={busy} onClick={() => void transmit(pending)}>原样重试这次操作</button></div></section> : null}
    {conflict ? <section className="cm-alert" aria-label="课堂状态变化"><h2>另一页面已经更新课堂</h2><p>你的本机草稿：{answerDescription(answer)}</p><p>最新保存的草稿：{answerDescription(latest?.draft ?? null)}</p><p>选择后才会切换；原稿会保留可查看的副本。已经出现过的题目和讲解不会倒退。</p><div><button className="btn" onClick={() => adopt(true)}>保留我的草稿并读取最新</button><button className="btn" onClick={() => adopt(false)}>采用最新并保留原稿副本</button></div></section> : null}
    {!loading && session?.status === "completed" ? <section className="cm-complete"><div className="cm-complete-icon"><Check size={30} /></div><span className="cm-eyebrow">给家长的本次简报</span><h1 ref={title} tabIndex={-1}>今天先到这里</h1>{session.feedback.map(t => <p key={t}>{t}</p>)}<div className="cm-brief-counts"><span>保留作答 <strong>{session.progress.submittedSteps} 步</strong></span><span>明确跳过 <strong>{session.progress.skippedSteps} 步</strong></span></div><p className="cm-muted">实际收到的提示、首次作答和订正已随课堂保存。这里不以课程进度判断掌握。</p><button className="btn btn-black" onClick={() => { leaveSaved(); onNavigate("/platform/market"); }}>回到课程市场<ArrowRight size={16} /></button><button className="btn" onClick={()=>{leaveSaved();onNavigate("/platform/learner");}}>查看知识地图<ArrowRight size={16}/></button></section> : null}
    {!loading && session && step ? <div className="cm-classroom-layout"><section className="cm-lesson-pane" aria-label="当前课堂">
      <div className="cm-task-heading"><span className="cm-eyebrow">{step.phase === "instruction" ? "看一个例子" : step.phase === "check" ? "换个情境试试" : step.phase === "finish" ? "回顾一下" : "动手试一试"}</span><h1 ref={title} tabIndex={-1}>{step.title}</h1><button className="btn cm-speech" onClick={() => speech.speaking ? speech.stop() : speech.speak([...(instructionChunked ? [instructionText] : step.text), step.interaction?.prompt ?? "", step.visual?.caption ?? ""].join("。"))}><Volume2 size={16} />{speech.speaking ? "停止听读" : instructionChunked ? "听读这一小段" : "听读这一步"}</button></div>
      <div className={`cm-task-text cm-density-${step.presentation.density}`}>{(instructionChunked ? [instructionText] : step.text).map((text, i) => <p key={i}>{text}</p>)}</div>{instructionChunked ? <nav className="cm-instruction-pages" aria-label="课堂讲解分段"><button className="btn" disabled={instructionPage === 0} onClick={() => { speech.stop(); setInstructionReading({ id: step.id, page: instructionPage - 1 }); }}>上一小段</button><span>第 {instructionPage + 1} / {pages.length} 段</span><button className="btn" disabled={lastInstructionPage} onClick={() => { speech.stop(); setInstructionReading({ id: step.id, page: instructionPage + 1 }); }}>下一小段</button></nav> : null}{step.notice ? <p className="cm-muted">{step.notice}</p> : null}{speech.error ? <p role="status" className="cm-muted">{speech.error}</p> : null}
      {session.status === "paused" ? <div className="cm-paused"><Coffee size={30} /><h2>先休息，回来接着学</h2><p>当前位置已保存。你的作答：{childAnswerText(session, answer)}</p><button className="btn btn-black" disabled={busy || !!pending || conflict} onClick={() => act("resume")}><Play size={16} />继续这一步</button></div> : null}
      <CourseMarketAnswer step={step} answer={answer} onChange={change} disabled={blocked} />
      {session.attempts.length ? <div className="cm-attempts" aria-label="本步作答记录">{session.attempts.map(a => <div key={a.id}><strong>{a.first ? "第一次尝试" : `第 ${a.number} 次尝试`}</strong><p>{childAnswerText(session, a.answer)}</p><p>{a.grade.feedback}</p><small>{helpLabels[a.helpLevel]}</small></div>)}</div> : null}
      {step.interaction?<details className="cm-adult-help"><summary>如实记录这次成人帮助</summary><label>成人提供的帮助<select aria-label="成人提供的帮助" value={adultHelp} disabled={blocked} onChange={e=>setAdultHelp(e.target.value as ClassroomAdultHelp)}><option value="unknown">不清楚</option><option value="none">没有帮助</option><option value="access_only">仅逐字读题、放大或按原话代记</option><option value="math_hint">给过数学提示</option><option value="answer">讲过做法或答案</option></select></label><p className="cm-muted">帮助后的进步也会保留；它与孩子独立完成分开记录。</p></details>:null}
      <footer className="cm-lesson-actions">{step.interaction ? <button className="btn btn-black" disabled={blocked || !session.capabilities.canSubmit || !answerFitsStep(step, answer)} onClick={() => answer && act("submit", { answer,adultHelp })}><Check size={17} />{session.attempts.length ? "保存这次订正" : "试好了，提交"}</button> : null}{session.capabilities.canNext ? <button className={`btn ${!step.interaction ? "btn-black" : ""}`} disabled={blocked} onClick={() => act("next")}><ArrowRight size={17} />{session.stepIndex === session.stepCount - 1 ? "结束并保存记录" : "下一小步"}</button> : null}{session.capabilities.canPause ? <button className="btn" disabled={blocked} onClick={() => act("pause", { draft: answer,adultHelp })}><Pause size={16} />休息并保存</button> : null}</footer>
      {session.status === "active" ? <button className="cm-text-button cm-skip" disabled={blocked || !session.capabilities.canSkip} onClick={() => act("skip")}>这一步先跳过 · 暂不判断会不会</button> : null}
      <p className="cm-muted cm-draft-status" role="status">{dirty ? "输入已在本机保留，提交或休息后保存到课堂。" : "当前已保存的位置可以重新打开。"}</p>
    </section><aside className="cm-tutor-pane" aria-label="小C课程辅导"><header><div className="cm-tutor-avatar"><BookOpen size={23} /></div><div><h2>小C陪你学</h2><p>标准课程讲解</p></div></header><p className="cm-muted">这些快捷按钮会提供当前这一步的审核课程提示。需要时可以放慢或休息。</p>
      <div className="cm-help-controls"><button disabled={blocked || !session.capabilities.canRequestHelp} onClick={() => act("not_understood")}><HelpCircle size={17} />没懂，慢一点</button><button disabled={blocked || !session.capabilities.canRequestHelp} onClick={() => act("request_help")}>换种讲法</button><button disabled={blocked || !session.capabilities.canSkip} onClick={() => act("too_easy")}>太简单，跳过这步</button><button disabled={blocked || !session.capabilities.canPause} onClick={() => act("pause", { draft: answer,adultHelp })}><Coffee size={17} />休息一下</button></div>
      {!renderAiChat ? <div className="cm-messages" aria-label="本步对话">{session.messages.filter(m => m.text !== delivery?.text).map(m => <div key={m.id} className={`cm-message cm-message-${m.role}`}><small>{m.role === "user" ? "你的问题" : "标准课程回应"}</small><p>{m.text}</p></div>)}</div> : null}
      {delivery ? <section className="cm-help-delivery" aria-label="当前标准讲解"><div><strong>{delivery.level === "P" ? "先给一个小提示" : "一起看这段讲解"}</strong><small>{delivery.source === "model" ? "AI 讲解 · " : "标准讲解 · "}{delivery.status === "acknowledged" ? "已确认看到" : "等待你确认看到"}</small></div><div ref={deliveryBody} className="cm-help-text">{visibleText}</div>{chunked ? <nav aria-label="讲解分段"><button className="btn" disabled={page === 0} onClick={() => { speech.stop(); showHelpPage(page - 1); }}>上一小段</button><span>{Math.min(page + 1, chunks.length)} / {chunks.length}</span><button className="btn" disabled={lastPage} onClick={() => { speech.stop(); showHelpPage(page + 1); deliveryBody.current?.scrollIntoView({ block: "center", behavior: "instant" }); }}>下一小段</button></nav> : null}<div className="cm-help-footer"><button className="cm-text-button" onClick={() => speech.speak(visibleText ?? "")}><Volume2 size={15} />听读这段</button>{delivery.status === "issued" && lastPage && (!instructionDelivery || lastInstructionPage) ? <button className="btn btn-black" disabled={blocked} onClick={() => act("ack_help", { deliveryId: delivery.id })}>这段我看到了</button> : null}</div></section> : null}
      {renderAiChat ? renderAiChat({ session, disabled: blocked, onSessionChanged: accept }) : <form className="cm-ask" onSubmit={e => { e.preventDefault(); if (chat.trim()) act("ask", { text: chat }); }}><label htmlFor="cm-child-question">想说的话，也可以写下来</label><textarea id="cm-child-question" value={chat} disabled={blocked} maxLength={1000} onChange={e => setChat(e.target.value)} placeholder="我想问……" /><button className="btn" disabled={blocked || !chat.trim()}><Send size={16} />发送</button></form>}
    </aside></div> : null}
    {backup || oldDrafts.length ? <details className="cm-draft-copies"><summary>查看本机保留的未提交草稿</summary>{backup ? <div><strong>切换前的原稿副本</strong><p>{backup.stepId}：{answerDescription(backup.answer)}</p><small>{new Date(backup.savedAt).toLocaleString()}</small></div> : null}{oldDrafts.map(v => <div key={v.stepId}><strong>之前步骤的未提交草稿</strong><p>{v.stepId}：{answerDescription(v.answer)}</p><small>这是本机记录，不是已提交的尝试。</small></div>)}</details> : null}
  </section>;
}
