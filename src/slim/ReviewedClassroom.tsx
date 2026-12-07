import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Check, Coffee, HelpCircle, MessageCircle, Pause, X } from "lucide-react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { AuthApiError } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { useDraftGuard } from "../study/organization/useDraftGuard.ts";
import { RuntimeCourseAiChat as CourseAiChat, type AiChatSession } from "./CourseAiChat.tsx";
import { createReviewedClassroomApi, emptyReviewedDraft, parseReviewedResult, type AdultHelp, type ReviewedAction, type ReviewedDraft, type ReviewedResult, type ReviewedSession, type ReviewedTask } from "./reviewed-classroom-api.ts";
import { backupReviewedDraft, clearReviewedAction, draftDescription, otherReviewedDrafts, readReviewedAction, readReviewedBackup, restoreReviewedDraft, sameDraft, saveReviewedAction, saveReviewedDraft } from "./reviewed-classroom-local.ts";
import { AreaGrid, GardenDecoration, TeachingDiagram, fractionText } from "./reviewed-classroom-visual.tsx";
import "./course-market.css";
import "./reviewed-classroom.css";
const titles = { opening: "准备出发", check: "先试一试", teaching: "一起看图", practice: "动手练习", transfer: "换个情境", report: "回顾这节课" };
const errorText = (e: unknown) => e instanceof Error ? e.message : "这次操作还没有确认，原输入会保留。";
const helpLabels = { I: "本次独立作答", P: "看过提示后作答", E: "得到讲解后作答", unknown: "独立完成情况待确认" };
export default function ReviewedClassroom({ initial, onNavigate }: { initial: ReviewedSession; onNavigate: (path: string) => boolean }) {
  const { request } = useAuth(), api = useMemo(() => createReviewedClassroomApi(request), [request]);
  const restored = useMemo(() => restoreReviewedDraft(initial), [initial]);
  const [session, setSession] = useState(initial), [answer, setAnswer] = useState(restored.answer);
  const [edited, setEdited] = useState(restored.edited), editedRef = useRef(restored.edited);
  const [pending, setPending] = useState(() => readReviewedAction(initial.id)), [latest, setLatest] = useState<ReviewedSession | null>(restored.conflict ? initial : null);
  const [busy, setBusy] = useState(false), [aiBusy, setAiBusy] = useState(false), [error, setError] = useState(""), [storageError, setStorageError] = useState("");
  const [adultHelp, setAdultHelp] = useState<AdultHelp>("unknown"), [tab, setTab] = useState<"lesson" | "chat">("lesson"), [helpId, setHelpId] = useState<string | null>(null), [teachingPage, setTeachingPage] = useState(0);
  const [backup, setBackup] = useState(() => readReviewedBackup(initial.id));
  const current = useRef(session), local = useRef(answer), busyRef = useRef(false), alive = useRef(true), controller = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null), dialog = useRef<HTMLDialogElement>(null);
  current.current = session; local.current = answer;
  const dirty = edited || !sameDraft(answer, session.draft.answer), step = session.currentStep, task = step?.task;
  const blocked = busy || aiBusy || !!pending || !!latest || session.status !== "active";
  const leaveSaved = useDraftGuard(dirty || !!pending);
  const delivery = session.deliveries.find(d => d.status === "issued") ?? session.deliveries.find(d => d.id === helpId);
  useEffect(() => { alive.current = true; return () => { alive.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { setAdultHelp("unknown"); setTeachingPage(0); setHelpId(null); heading.current?.focus({ preventScroll: true }); }, [step?.id]);
  useEffect(() => {
    const el = dialog.current;
    if (delivery && !aiBusy && el && !el.open) el.showModal();
    if ((!delivery || aiBusy) && el?.open) el.close();
  }, [delivery?.id, aiBusy]);
  function accept(result: ReviewedResult) {
    const next = result.session, prev = current.current;
    if (next.version < prev.version) return;
    // An AI result may arrive after an edit. Preserve that unsent edit on this step.
    const savedEdit = result.receipt.action === "save_draft" && sameDraft(local.current, next.draft.answer);
    const preserve = next.currentStep?.id === prev.currentStep?.id && !savedEdit && (editedRef.current || !sameDraft(local.current, prev.draft.answer)) && (editedRef.current || !sameDraft(local.current, next.draft.answer));
    const value = preserve ? local.current : next.draft.answer;
    editedRef.current = preserve && editedRef.current; setEdited(editedRef.current);
    current.current = next; local.current = value; setSession(next); setAnswer(value);
    if (next.currentStep && !saveReviewedDraft(next, value, editedRef.current)) setStorageError("浏览器没有保存输入副本，请留在此页并保存到课堂。");
  }
  async function work(fn: (signal: AbortSignal, valid: () => boolean) => Promise<void>) {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError("");
    const owner = captureStorageSession(), c = new AbortController(); controller.current = c;
    const valid = () => owner() && alive.current && !c.signal.aborted;
    try { await fn(c.signal, valid); } catch (e) { if (valid()) setError(errorText(e)); }
    finally { busyRef.current = false; if (valid()) setBusy(false); }
  }
  async function send(input: ReviewedAction, signal: AbortSignal, valid: () => boolean, receiptOnly = false) {
    if (!saveReviewedAction(initial.id, input)) throw Error("浏览器无法保留这次操作，请允许保存网站数据后再试。请求尚未发送。");
    setPending(input);
    try {
      const result = receiptOnly ? await api.receipt(initial.id, input, signal) : await api.act(initial.id, input, signal);
      if (!valid()) throw new DOMException("aborted", "AbortError");
      clearReviewedAction(initial.id, input); setPending(null); accept(result); return result.session;
    } catch (e) {
      if (valid() && !receiptOnly && e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.code !== "account_mismatch") {
        clearReviewedAction(initial.id, input); setPending(null);
        if (e.status === 409) { const next = await api.load(initial.id, signal); if (valid()) setLatest(next); }
      }
      throw e;
    }
  }
  function command(s: ReviewedSession, action: ReviewedAction["action"], extra: object = {}): ReviewedAction {
    return { clientRequestId: crypto.randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action, ...extra } as ReviewedAction;
  }
  async function flush(signal: AbortSignal, valid: () => boolean) {
    let s = current.current;
    if (editedRef.current || !sameDraft(local.current, s.draft.answer)) {
      if (!s.capabilities.canSaveDraft) throw Error("请先继续课堂，再保存这份本机草稿。");
      s = await send(command(s, "save_draft", { draftRevision: s.draft.revision, answer: local.current }), signal, valid);
    }
    return s;
  }
  function perform(action: ReviewedAction["action"], extra: object = {}) {
    if (pending || latest || aiBusy || busyRef.current || !current.current.currentStep) return;
    void work(async (signal, valid) => {
      const s = action === "resume" ? current.current : await flush(signal, valid);
      if (!valid() || action === "save_draft") return;
      // Never advance a changed answer even if an old server projection allowed it.
      if (action === "next" && !s.capabilities.canNext) throw Error("当前答案有改动，请重新提交后继续。");
      await send(command(s, action, action === "submit" ? { draftRevision: s.draft.revision, answer: local.current, adultHelp } : extra), signal, valid);
      if (action === "ack_help" && valid()) setHelpId(null);
    });
  }
  function change(value: ReviewedDraft) {
    if (blocked || busyRef.current || sameDraft(value, local.current)) return;
    editedRef.current = true; setEdited(true); local.current = value; setAnswer(value);
    setStorageError(saveReviewedDraft(current.current, value, true) ? "" : "输入尚未保存在浏览器，请点“保存草稿”并等待确认。");
  }
  // Delay autosave until typing settles; writes share the same durable command path.
  useEffect(() => {
    if (!dirty || blocked || !task || error) return;
    const timer = setTimeout(() => perform("save_draft"), 700);
    return () => clearTimeout(timer);
  }, [answer, dirty, blocked, task?.id, error]);
  function adopt(keep: boolean) {
    if (!latest) return;
    if (!backupReviewedDraft(current.current, local.current)) { setError("原草稿副本未保存，暂不替换。请先复制下你的答案。"); return; }
    const value = keep && latest.currentStep?.id === current.current.currentStep?.id ? local.current : latest.draft.answer;
    if (latest.currentStep && !saveReviewedDraft(latest, value, keep && latest.currentStep?.id === current.current.currentStep?.id && editedRef.current)) { setError("本机输入未保存，请先不要关闭页面。"); return; }
    editedRef.current = keep && latest.currentStep?.id === current.current.currentStep?.id && editedRef.current; setEdited(editedRef.current);
    setSession(latest); current.current = latest; setAnswer(value); local.current = value; setLatest(null); setError(""); setBackup(readReviewedBackup(initial.id));
  }
  const aiSession: AiChatSession = { id: session.id, version: session.version, status: session.status, currentStep: step ? { id: step.id } : null,
    delivery: delivery ?? null,
    messages: session.deliveries.filter(d => d.status === "acknowledged").map(d => ({ id: d.id, role: "assistant", text: d.text, source: d.source, createdAt: d.createdAt })) };
  const texts = step?.teaching?.text ?? [], page = Math.min(teachingPage, Math.max(0, texts.length - 1));
  const finalTeachingPage = !texts.length || page === texts.length - 1;
  return <section className="rc-classroom" aria-label="分数互动课堂">
    <header className="rc-header"><button className="rc-icon-btn" aria-label="返回课程" onClick={() => { if (!dirty && !pending) leaveSaved(); onNavigate("/platform/courses"); }}><ArrowLeft size={20}/></button><div><small>StudyC · 数学课堂</small><strong>{session.title}</strong></div><span>{session.status === "completed" ? "本次结束" : `${session.stepIndex + 1} / ${session.stepCount}`}</span></header>
    <div className="rc-progress" aria-label="课堂进度">{Object.entries(titles).map(([name, label], i) => <span key={name} className={step?.name === name ? "current" : i < session.stepIndex ? "past" : ""}>{label}</span>)}</div>
    {error ? <div className="rc-alert" role="alert">{error}</div> : null}{storageError ? <div className="rc-alert" role="alert">{storageError}</div> : null}
    {pending ? <section className="rc-recovery" aria-label="核对原操作"><strong>{busy ? "正在保存这次操作…" : "还没收到这次操作的确认"}</strong><p>原输入仍在。先核对，再继续。</p><button className="rc-btn" disabled={busy} onClick={() => void work(async (signal, valid) => { await send(pending, signal, valid, true); })}>查询原操作</button><button className="rc-btn" disabled={busy} onClick={() => void work(async (signal, valid) => { await send(pending, signal, valid); })}>原样重试</button></section> : null}
    {aiBusy ? <p className="rc-alert" role="status">AI 操作正在核对，请在聊天区继续处理。<button className="rc-btn" onClick={() => setTab("chat")}>查看聊天</button></p> : null}
    {latest ? <section className="rc-recovery" aria-label="课堂状态变化"><h2>另一个页面更新了课堂</h2><p>这页的输入：{draftDescription(answer)}</p><p>服务器已保存：{draftDescription(latest.draft.answer)}</p><button className="rc-btn" onClick={() => adopt(true)}>保留我的输入，读取最新进度</button><button className="rc-btn" onClick={() => adopt(false)}>使用服务器记录，备份原输入</button></section> : null}
    <nav className="rc-mobile-tabs" aria-label="课堂与聊天"><button aria-pressed={tab === "lesson"} onClick={() => setTab("lesson")}><BookOpen size={17}/>课堂</button><button aria-pressed={tab === "chat"} onClick={() => setTab("chat")}><MessageCircle size={17}/>问小C</button></nav>
    <div className={`rc-layout rc-show-${tab}`}>
      <section className="rc-stage" aria-label="当前课堂">
        <article className="rc-card">
          {session.status === "completed" ? <><span className="rc-kicker">本次记录</span><h1 ref={heading} tabIndex={-1}>今天先到这里</h1><Summary session={session}/><button className="rc-btn rc-primary" onClick={() => { leaveSaved(); onNavigate("/platform/courses"); }}>回到我的课程<ArrowRight size={17}/></button></> : step ? <>
            <span className="rc-kicker">{titles[step.name]}</span>
            <h1 ref={heading} tabIndex={-1}>{step.name === "opening" ? session.title : task?.title ?? (step.name === "teaching" ? "从一块地，看懂几分之几" : "这次学习留下了什么")}</h1>
            {session.status === "paused" ? <div className="rc-paused"><Coffee size={32}/><h2>休息一下，回来接着学</h2><p>课堂位置和已保存的输入都在这里。</p><button className="rc-btn rc-primary" disabled={busy || aiBusy || !!pending || !!latest} onClick={() => perform("resume")}>继续这一步<ArrowRight size={17}/></button></div> : null}
            {step.name === "opening" ? <><p className="rc-muted">用一张图，看懂分数乘分数</p><GardenDecoration/><p>先试一个小问题，再一起看看图。你随时可以求助。</p><p className="rc-muted">约 8–10 分钟，没有倒计时。</p><ul className="rc-objectives">{step.objectives?.map(t => <li key={t}>{t}</li>)}</ul></> : null}
            {step.teaching ? <><div className="rc-teach-copy"><p>{session.presentation.density === "compact" ? texts.join("\n") : texts[page]}</p></div><TeachingDiagram example={step.teaching.example} divided={session.presentation.density === "compact" || page >= texts.length - 3}/>{session.presentation.density === "one_action" && texts.length > 1 ? <nav className="rc-reading" aria-label="分段讲解"><button className="rc-btn" disabled={page === 0} onClick={() => setTeachingPage(p => p - 1)}>上一小段</button><span>{page + 1} / {texts.length}</span><button className="rc-btn" disabled={finalTeachingPage} onClick={() => setTeachingPage(p => p + 1)}>继续看<ArrowRight size={16}/></button></nav> : null}</> : null}
            {task ? <><p className="rc-prompt">{task.prompt}</p><TaskAnswer task={task} draft={answer ?? emptyReviewedDraft(task)} disabled={blocked} onChange={change}/>
              {session.attempts.length ? <section className="rc-attempts" aria-label="本题作答记录">{session.attempts.map(a => <div key={a.id} className={`rc-feedback ${a.grade.status}`}><strong>{a.first ? "第一次尝试" : `第 ${a.number} 次尝试`}</strong><p>{draftDescription(a.answer)}</p><p>{a.grade.feedback}</p><small>{helpLabels[a.helpLevel]}</small></div>)}</section> : null}
              <details className="rc-adult-help"><summary>这次有人帮忙吗？</summary><label>本次成人帮助<select value={adultHelp} disabled={blocked} onChange={e => setAdultHelp(e.target.value as AdultHelp)}><option value="unknown">不清楚，先如实保留</option><option value="none">没有帮助，自己完成</option><option value="access_only">只帮忙读题或按原话输入</option><option value="math_hint">给过数学提示</option><option value="answer">讲过做法或答案</option></select></label><small>得到帮助的进步也会保留，与独立完成分开记录。</small></details>
            </> : null}
            {step.name === "report" ? <Summary session={session}/> : null}
            <div className="rc-actions">
              {task ? <button className="rc-btn rc-primary" disabled={blocked || (!dirty && !session.capabilities.canSubmit) || !answer} onClick={() => perform("submit")}><Check size={18}/>{session.attempts.length ? "提交这次订正" : "试好了，提交"}</button> : null}
              {session.capabilities.canNext ? <button className={`rc-btn ${!task ? "rc-primary" : ""}`} disabled={blocked || dirty || !!step.teaching && session.presentation.density === "one_action" && !finalTeachingPage} onClick={() => perform("next")}>{step.name === "opening" ? "开始看看" : step.name === "report" ? "结束并保存记录" : step.name === "teaching" ? "进入练习" : "下一小步"}<ArrowRight size={18}/></button> : null}
              {task ? <button className="rc-btn" disabled={blocked || !session.capabilities.canRequestHelp} onClick={() => perform("request_help")}><HelpCircle size={18}/>给我一点提示</button> : null}
            </div>
            <div className="rc-secondary-actions">{session.capabilities.canPause ? <button disabled={blocked} onClick={() => perform("pause")}><Pause size={16}/>休息并保存</button> : null}{session.capabilities.canFinish ? <button disabled={busy || aiBusy || !!pending || !!latest || session.status === "paused" && dirty} onClick={() => perform("finish")}>今天先到这里</button> : null}{dirty ? <button disabled={blocked} onClick={() => perform("save_draft")}>保存草稿</button> : null}</div>
            <p className="rc-save-state" role="status">{pending ? "正在核对保存结果，请先留在这里。" : dirty ? "输入在这台设备上，尚待服务器确认。" : "当前位置和输入已保存，可以回来继续。"}</p>
          </> : null}
        </article>
        {backup ? <details className="rc-backup"><summary>查看保留的原输入副本</summary><p>{draftDescription(backup.answer)}</p></details> : null}
        {otherReviewedDrafts(session.id, step?.id).length ? <details className="rc-backup"><summary>之前步骤未提交的输入</summary>{otherReviewedDrafts(session.id, step?.id).map(d => <p key={d.stepId}>{draftDescription(d.answer)}</p>)}</details> : null}
        <p className="rc-source">课程依据：北京版《数学六年级上册》分数乘法，第 5–6 页。图解与课程内容经过审核。</p>
      </section>
      <aside className="rc-chat" aria-label="小C课堂辅导"><header><div className="rc-avatar"><BookOpen size={25}/></div><h2>小C陪你学<small>围绕眼前这一步，一起想</small></h2></header>
        <p className="rc-muted">说说哪里不明白，或者先看一个小提示。</p>
        {task ? <button className="rc-btn rc-help-quick" disabled={blocked || !session.capabilities.canRequestHelp} onClick={() => perform("request_help")}><HelpCircle size={17}/>我没太懂，给点提示</button> : null}
        {session.deliveries.filter(d => d.status === "acknowledged").length ? <details className="rc-help-history"><summary>看过的提示与讲解</summary>{session.deliveries.filter(d => d.status === "acknowledged").map(d => <button className="rc-btn" key={d.id} onClick={() => setHelpId(d.id)}>{d.source === "model" ? "AI 讲解" : `第 ${d.ordinal} 层提示`}</button>)}</details> : null}
        {dirty ? <p className="rc-save-state">先保存当前输入，小C就能看到这份草稿。</p> : null}
        <CourseAiChat<ReviewedResult> session={aiSession} disabled={blocked || dirty} onSessionChanged={accept} parseResult={parseReviewedResult} onBusyChange={setAiBusy} questionPlaceholder="比如：这里说的是哪一部分？"/>
      </aside>
    </div>
    <dialog ref={dialog} className="rc-help-dialog" onCancel={e => { e.preventDefault(); if (delivery?.status === "acknowledged") setHelpId(null); }} aria-labelledby="rc-help-title">
      {delivery ? <><div className="rc-dialog-heading"><span className="rc-kicker">{delivery.source === "model" ? "AI 讲解" : `第 ${delivery.ordinal} 层提示`}</span><button className="rc-icon-btn" aria-label="关闭提示并返回题目" disabled={busy || !!pending || session.status !== "active" && delivery.status === "issued"} onClick={() => delivery.status === "issued" ? perform("ack_help", { deliveryId: delivery.id }) : setHelpId(null)}><X size={20}/></button></div><h2 id="rc-help-title">先想这一个小问题</h2><p>{delivery.text}</p><p className="rc-muted">你的输入还在，提示不会替你填写答案。</p>{session.status === "paused" && delivery.status === "issued" ? <button className="rc-btn rc-primary" disabled={busy || !!pending} onClick={() => perform("resume")}>恢复课堂后继续</button> : <button className="rc-btn rc-primary" disabled={busy || !!pending || !!latest} onClick={() => delivery.status === "issued" ? perform("ack_help", { deliveryId: delivery.id }) : setHelpId(null)}>{delivery.status === "issued" ? "这段我看到了，返回题目" : "返回题目"}<ArrowRight size={18}/></button>}<button className="rc-btn" disabled={busy || aiBusy || !!pending || !!latest || session.status === "paused" && dirty} onClick={() => perform("finish")}>今天先到这里</button>{pending ? <div role="status"><p>正在核对保存结果。</p><button className="rc-btn" disabled={busy} onClick={() => void work(async (signal, valid) => { await send(pending, signal, valid, true); })}>查询原操作</button><button className="rc-btn" disabled={busy} onClick={() => void work(async (signal, valid) => { await send(pending, signal, valid); })}>原样重试</button></div> : null}{latest ? <div className="rc-alert"><p>课堂已变化，先保留输入并核对最新进度。</p><button className="rc-btn" onClick={() => adopt(true)}>保留输入，读取最新</button></div> : null}{error ? <p role="alert">{error}</p> : null}</> : null}
    </dialog>
  </section>;
}
function Summary({ session }: { session: ReviewedSession }) {
  return <><p>这节课的输入、尝试和得到的帮助都已保留。</p><div className="rc-summary"><div><strong>{session.progress.attemptedTasks}<small> / {session.progress.totalTasks}</small></strong><span>尝试过的题目</span></div><div><strong>{session.progress.submissionCount}</strong><span>保存的作答</span></div><div><strong>{session.progress.acknowledgedHints}</strong><span>确认看过的提示与讲解</span></div></div><p className="rc-muted">完成课程不等于完全掌握。没有作答的部分，暂不判断会不会。</p></>;
}
function TaskAnswer({ task, draft, disabled, onChange }: { task: ReviewedTask; draft: ReviewedDraft; disabled: boolean; onChange: (d: ReviewedDraft) => void }) {
  if (task.kind === "reference_choice" && draft.kind === task.kind) return <><AreaGrid rows={1} columns={task.wholePortion.denominator} baseCells={Array.from({ length: task.wholePortion.numerator }, (_, i) => i)}/><div className="rc-choices" role="group" aria-label="选择参照范围">{task.options.map(o => <button className="rc-choice" key={o.id} aria-pressed={draft.choiceId === o.id} disabled={disabled} onClick={() => onChange({ ...draft, choiceId: o.id })}>{o.label}</button>)}</div></>;
  if (draft.kind === "reference_choice") return null;
  return <>
    {task.kind === "area_fraction" && draft.kind === task.kind ? <><div className="rc-legend"><span><i/>蔬菜地</span><span><i className="hatched"/>番茄</span><span><i className="empty"/>未种菜</span></div><div className="rc-figures" role="group" aria-label="选择一幅图">{task.diagram.figures.map(f => <button className="rc-figure" key={f.id} aria-pressed={draft.figureId === f.id} disabled={disabled} onClick={() => onChange({ ...draft, figureId: f.id })}><AreaGrid {...task.diagram} selectedCells={f.selectedCells} squareCells/><strong>{f.label}</strong></button>)}</div></> : null}
    {task.kind === "formula_fraction" && draft.kind === task.kind ? <><GardenDecoration transfer/><div className="rc-choices" role="group" aria-label="选择算式">{task.operations.map(op => <button className="rc-choice" key={op} aria-pressed={draft.operation === op} disabled={disabled} onClick={() => onChange({ ...draft, operation: op })}>{fractionText(task.wholePortion)} {({ add: "+", multiply: "×", divide: "÷" })[op]} {fractionText(task.partPortion)}</button>)}</div></> : null}
    <div className="rc-fraction-answer"><span>占整块{task.kind === "formula_fraction" ? "花圃" : "地"}的</span><div className="rc-fraction-input"><input aria-label="分子" inputMode="numeric" autoComplete="off" maxLength={16} disabled={disabled} value={draft.numerator} onChange={e => onChange({ ...draft, numerator: e.target.value })}/><span/><input aria-label="分母" inputMode="numeric" autoComplete="off" maxLength={16} disabled={disabled} value={draft.denominator} onChange={e => onChange({ ...draft, denominator: e.target.value })}/></div></div>
  </>;
}
