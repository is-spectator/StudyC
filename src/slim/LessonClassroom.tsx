import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Pause, RefreshCw } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import { useDraftGuard } from "../study/organization/useDraftGuard";
import { createLessonApi, type AdultHelp, type LessonAction, type LessonActionName, type LessonDraft, type LessonSession } from "./lesson-api";
import { emptyLessonDraft, initialLessonDraft, sameLessonDraft } from "./lesson-draft";
import { clearLocalLessonDraft, clearPendingLessonAction, preserveLessonDraft, readLocalLessonDraft, readPendingLessonAction, readPreservedLessonDrafts, readUnsubmittedLessonDrafts, resolveLessonCache, saveLocalLessonDraft, savePendingLessonAction, readLessonReadingPosition, saveLessonReadingPosition, type LocalLessonDraft } from "./lesson-local";
import { lessonPath } from "./lesson-route";
import { reviewedCoursePath } from "./reviewed-course-route";
import LessonAnswerEditor, { adultHelpLabels } from "./LessonAnswerEditor";
import SegmentDiagram from "./SegmentDiagram";
import { lessonBodyVisible, lessonDeliveryStatus, lessonReadingChunks, sameStepResumeDraft, staleDraftReceiptNeedsReview } from "./lesson-presentation";
import { readTeachingOperation, type PendingTeachingOperation } from "./lesson-teaching-local";
import { preparationPath } from "./preparation-route";
import { adultAvailabilityLabels, type AdultAvailability } from "./preparation-settings";

const LessonTeachingPanel = lazy(() => import("./LessonTeachingPanel"));

const message = (cause: unknown) => cause instanceof Error ? cause.message : "暂时没有完成，请先核对课堂状态。";
const actionLabels: Record<LessonActionName, string> = { submit: "保存作答", next: "进入下一步", skip: "暂放本步", pause: "暂停保存", resume: "恢复课堂", request_help: "请求帮助", ack_help: "记录帮助已显示", clarify_concept: "记录额外核查" };
const checkLabels: Record<string, string> = { coverage: "列举过程", deduplication: "重复情况", validity: "端点选择", groups: "分组记录", total: "填写的总数", addition: "相加记录", endpoints: "线段两端", between: "中间位置", sameSegment: "同段判断", explanation: "说明记录" };
const statuses: Record<string, string> = { unobserved: "过程未观察", incomplete: "仍有未列出的部分", complete: "本次列举完整", unique: "本次未重复", repeated: "本次有重复", valid: "本次端点记录有效", invalid: "有待核对的端点", correct: "本次记录符合题意", incorrect: "本次仍需核对", recorded: "已保存，待结合过程查看" };

export default function LessonClassroom({ studySetId, sessionId, onNavigate }: { studySetId: string; sessionId: string; onNavigate: (path: string) => boolean }) {
  const { request } = useAuth(), api = useMemo(() => createLessonApi(request, studySetId), [request, studySetId]);
  const [session, setSession] = useState<LessonSession | null>(null), [latest, setLatest] = useState<LessonSession | null>(null);
  const [draft, setDraft] = useState<LessonDraft>(emptyLessonDraft), [baseline, setBaseline] = useState<LessonDraft>(emptyLessonDraft);
  const [selectedEndpoint, setSelectedEndpoint] = useState<string | null>(null);
  const [pending, setPending] = useState<LessonAction | null>(() => readPendingLessonAction(sessionId));
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [conflict, setConflict] = useState(false);
  const [agentEnabled, setAgentEnabled] = useState(false), [agentBusy, setAgentBusy] = useState(false);
  const [agentPending, setAgentPending] = useState<PendingTeachingOperation["kind"] | null>(() => readTeachingOperation(sessionId)?.kind ?? null);
  const [resumeAdult, setResumeAdult] = useState<AdultAvailability | "">("");
  const [clarificationAdult, setClarificationAdult] = useState<AdultHelp>("unknown");
  const [readingPositions, setReadingPositions] = useState<Record<string, number>>({});
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [storageWarning, setStorageWarning] = useState(false);
  const [preserved, setPreserved] = useState(() => readPreservedLessonDrafts(sessionId));
  const [unsubmitted, setUnsubmitted] = useState<LocalLessonDraft[]>([]);
  const scope = useRef<AbortController | null>(null), lock = useRef(false), helpElement = useRef<HTMLParagraphElement>(null);
  const taskHeading = useRef<HTMLHeadingElement>(null), pauseHeading = useRef<HTMLHeadingElement>(null), finishHeading = useRef<HTMLHeadingElement>(null);
  const automaticInstruction = useRef(new Set<string>()), acknowledged = useRef(new Set<string>());
  const requestedDeliveryFocus = useRef<string | null>(null);
  const dirty = !sameLessonDraft(draft, baseline) || selectedEndpoint !== null;
  const leaveSaved = useDraftGuard(dirty || pending !== null || agentPending !== null);
  const step = session?.currentStep ?? null;
  const agentBlocks = agentBusy || agentPending === "apply";
  const frozen = busy || agentBlocks || pending !== null || conflict || session?.status !== "active";
  const density = step?.presentation?.density ?? "compact";
  const promptParts = density === "one_action" && step?.presentation ? step.presentation.instructionChunks : [step?.prompt ?? ""];
  const deliveryParts = session?.delivery ? lessonReadingChunks(session.delivery.text, density) : [];
  const deliveryReadingKey = `${step?.id}:${session?.delivery?.deliveryId}`;
  const deliveryIndex = step && session?.delivery ? Math.min(deliveryParts.length - 1, readingPositions[deliveryReadingKey] ?? readLessonReadingPosition(sessionId, step.id, session.delivery.deliveryId, deliveryParts.length)) : 0;
  const deliveryFullyShown = !session?.delivery || deliveryIndex === deliveryParts.length - 1;
  function readingPage(index: number) {
    if (!step || !session?.delivery) return;
    const contentId = session.delivery.deliveryId;
    setReadingPositions((value) => ({ ...value, [deliveryReadingKey]: index }));
    if (!saveLessonReadingPosition(sessionId, step.id, contentId, index, deliveryParts.length)) setNotice("这次分段阅读的位置未能留在本机，刷新后会从开头回看；作答草稿仍单独保留。");
  }

  function persist(value: LessonDraft, endpoint: string | null, current = session, currentBaseline = baseline) {
    if (!current?.currentStep) return;
    const saved = saveLocalLessonDraft({ schema: 2, sessionId, stepId: current.currentStep.id, baseVersion: current.version, draft: value, selectedEndpoint: endpoint, baseline: currentBaseline });
    setStorageWarning(!saved);
  }
  function edit(value: LessonDraft, endpoint = selectedEndpoint) { setDraft(value); setSelectedEndpoint(endpoint); persist(value, endpoint); }
  function selectEndpoint(value: string | null) { setSelectedEndpoint(value); persist(draft, value); }
  function restore(value: LessonSession) {
    const serverDraft = initialLessonDraft(value);
    const cached = value.currentStep ? readLocalLessonDraft(sessionId, value.currentStep.id) : null;
    const restored = resolveLessonCache(cached, serverDraft, value.version);
    setUnsubmitted(readUnsubmittedLessonDrafts(sessionId, value.currentStep?.id ?? null));
    setSession(value); setBaseline(serverDraft); setSelectedEndpoint(restored.selectedEndpoint); setDraft(restored.draft);
    if (restored.needsReview) {
      setLatest(value); setConflict(true);
      setNotice("服务端课堂已有更新。本机草稿仍保留，请核对后选择怎样继续。");
    } else {
      persist(restored.draft, restored.selectedEndpoint, value, serverDraft);
      if (cached) setNotice(restored.restoredLocal ? "已恢复本账户在这一步保留的未提交草稿。" : "已恢复服务端保存的最新草稿。");
    }
  }

  useEffect(() => {
    const controller = new AbortController(); scope.current = controller;
    setLoading(true);
    void api.load(sessionId, controller.signal).then((value) => { if (!controller.signal.aborted) restore(value); }).catch((cause) => { if (!controller.signal.aborted) setError(message(cause)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, sessionId]);

  function apply(value: LessonSession, action: LessonAction, receiptVersion: number) {
    const changed = session?.currentStep?.id !== value.currentStep?.id;
    const serverDraft = initialLessonDraft(value);
    if (staleDraftReceiptNeedsReview(action, receiptVersion, value.version, serverDraft)) {
      setLatest(value); setConflict(true); setNotice("上次操作已保存，但课堂随后又有修改；当前草稿仍保留，请核对最新内容后再继续。"); return false;
    }
    if (changed && !["next", "skip"].includes(action.action) && session?.currentStep) {
      setLatest(value); setConflict(true); setNotice("另一窗口已推进课堂。你的旧步骤草稿已保留，请核对后采用最新步骤。"); return false;
    }
    if (session?.currentStep && changed) clearLocalLessonDraft(sessionId, session.currentStep.id);
    setSession(value);
    if (changed) {
      const next = initialLessonDraft(value); setDraft(next); setBaseline(next); setSelectedEndpoint(null);
      if (value.currentStep) persist(next, null, value, next);
    } else if (action.action === "resume") {
      const next = sameStepResumeDraft(draft, selectedEndpoint, initialLessonDraft(value));
      setDraft(next.draft); setBaseline(next.baseline); setSelectedEndpoint(next.selectedEndpoint);
      persist(next.draft, next.selectedEndpoint, value, next.baseline);
    } else if (action.action === "submit") {
      setDraft(serverDraft); setBaseline(serverDraft); setSelectedEndpoint(null); persist(serverDraft, null, value, serverDraft);
    } else if (action.action === "pause") {
      setDraft(serverDraft); setBaseline(serverDraft); persist(serverDraft, selectedEndpoint, value, serverDraft);
    } else { setBaseline(serverDraft); persist(draft, selectedEndpoint, value, serverDraft); }
    setError(""); setConflict(false); setLatest(null);
    setUnsubmitted(readUnsubmittedLessonDrafts(sessionId, value.currentStep?.id ?? null));
    return true;
  }

  async function execute(action: LessonAction): Promise<LessonSession | null> {
    if (lock.current) return null;
    lock.current = true; setBusy(true); setError(""); setNotice("");
    setPending(action); savePendingLessonAction(sessionId, action);
    const signal = scope.current?.signal;
    try {
      const result = await api.action(sessionId, action, signal);
      if (signal?.aborted) return null;
      clearPendingLessonAction(sessionId); setPending(null);
      if (!apply(result.session, action, result.receipt.sessionVersion)) return null;
      if (action.action === "pause") setNotice("本步草稿与进度已保存。暂停不会记成答错。");
      return result.session;
    } catch (cause) {
      if (signal?.aborted) return null;
      setError(message(cause));
      if (cause instanceof AuthApiError && cause.status === 409) setConflict(true);
      else if (cause instanceof AuthApiError && [400, 403, 404, 422].includes(cause.status)) { clearPendingLessonAction(sessionId); setPending(null); }
      else setNotice("这次操作结果尚未确认。先读取回执核对，不会自动重放。");
      return null;
    } finally { lock.current = false; if (!signal?.aborted) setBusy(false); }
  }

  function perform(kind: Exclude<LessonActionName, "clarify_concept">) {
    if (!session?.currentStep || pending || busy || agentBlocks || conflict) return Promise.resolve(null);
    if ((kind === "submit" || kind === "next") && (session.delivery?.kind === "instruction" && !deliveryFullyShown)) return Promise.resolve(null);
    const base = { clientRequestId: crypto.randomUUID(), expectedVersion: session.version, stepId: session.currentStep.id };
    const action: LessonAction = kind === "submit" ? { ...base, action: kind, answer: structuredClone(draft) }
      : kind === "pause" || kind === "skip" ? { ...base, action: kind, draft: structuredClone(draft) }
      : kind === "ack_help" ? { ...base, action: kind, deliveryId: session.delivery!.deliveryId }
      : kind === "resume" ? { ...base, action: kind, ...(resumeAdult ? { adultAvailability: resumeAdult } : {}) } : { ...base, action: kind };
    return execute(action);
  }
  function clarify(answer: "yes" | "no" | "unsure") {
    if (!session?.currentStep || frozen || !session.capabilities.canClarifyConcept) return;
    void execute({ clientRequestId: crypto.randomUUID(), expectedVersion: session.version, stepId: session.currentStep.id, action: "clarify_concept", answer, adultHelp: clarificationAdult });
  }

  async function reconcile() {
    if (!pending || lock.current) return;
    lock.current = true; setBusy(true); setError("");
    const signal = scope.current?.signal;
    try {
      const result = await api.receipt(sessionId, pending.clientRequestId, signal);
      if (signal?.aborted) return;
      clearPendingLessonAction(sessionId); setPending(null);
      if (apply(result.session, pending, result.receipt.sessionVersion)) setNotice("已从服务端回执核对上次操作，没有再次执行。");
    } catch (cause) {
      if (signal?.aborted) return;
      if (cause instanceof AuthApiError && cause.status === 404) setNotice("此刻还未找到回执。原请求仍保留；可以稍后核对，或按同一请求重试。");
      else setError(message(cause));
    } finally { lock.current = false; if (!signal?.aborted) setBusy(false); }
  }
  async function readLatest() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    const signal = scope.current?.signal;
    try {
      const value = await api.load(sessionId, signal);
      if (signal?.aborted) return;
      if (!session) restore(value);
      else { setLatest(value); setConflict(true); setNotice("已读取最新课堂，当前草稿没有被覆盖。请明确选择怎样继续。"); }
    } catch (cause) { if (!signal?.aborted) setError(message(cause)); }
    finally { lock.current = false; if (!signal?.aborted) { setBusy(false); setLoading(false); } }
  }
  function adoptLatest(keep: boolean) {
    if (!latest || busy || agentBusy) return;
    const sameStep = latest.currentStep?.id === session?.currentStep?.id;
    const needsBackup = session?.currentStep && (!sameStep || !keep) && (!sameLessonDraft(draft, initialLessonDraft(latest)) || selectedEndpoint !== null || !sameStep);
    if (needsBackup && session?.currentStep) {
      const cached = readLocalLessonDraft(sessionId, session.currentStep.id);
      const backup = preserveLessonDraft({ schema: 1, sessionId, stepId: session.currentStep.id, baseVersion: cached?.baseVersion ?? session.version, draft, selectedEndpoint });
      if (!backup) {
        setError("旧草稿副本未能保存在本机，暂未采用最新课堂；当前表单仍保留原稿。请先复制记录或释放本机存储后再试。");
        return;
      }
      setPreserved(readPreservedLessonDrafts(sessionId));
    }
    const nextDraft = keep && sameStep ? draft : initialLessonDraft(latest);
    const nextEndpoint = keep && sameStep ? selectedEndpoint : null;
    setSession(latest); setDraft(nextDraft); setBaseline(initialLessonDraft(latest)); setSelectedEndpoint(nextEndpoint);
    clearPendingLessonAction(sessionId); setPending(null); setConflict(false); setLatest(null); setError("");
    automaticInstruction.current.clear(); acknowledged.current.clear(); persist(nextDraft, nextEndpoint, latest, initialLessonDraft(latest));
    setUnsubmitted(readUnsubmittedLessonDrafts(sessionId, latest.currentStep?.id ?? null));
    setNotice(keep && sameStep ? "草稿已保留；接下来提交会采用最新课堂版本。" : needsBackup ? "已采用最新课堂；旧草稿已另存本机副本，刷新后仍可查看。" : "已采用最新课堂。");
  }

  const focusKey = loading ? "loading" : session?.status === "completed" ? "completed" : session?.status === "paused" ? `paused:${step?.id}` : step?.id;
  useEffect(() => {
    if (!focusKey || focusKey === "loading") return;
    const frame = requestAnimationFrame(() => {
      const heading = focusKey === "completed" ? finishHeading.current : focusKey.startsWith("paused:") ? pauseHeading.current : taskHeading.current;
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusKey]);

  useEffect(() => {
    const delivery = session?.delivery;
    if (!delivery || requestedDeliveryFocus.current !== delivery.deliveryId) return;
    requestedDeliveryFocus.current = null;
    const frame = requestAnimationFrame(() => {
      helpElement.current?.focus({ preventScroll: true });
      helpElement.current?.scrollIntoView({ block: "start", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [session?.delivery?.deliveryId]);

  useEffect(() => {
    if (!session || session.status !== "active" || !step || !["G01", "G02", "G04"].includes(step.id) || session.delivery || !session.capabilities.canRequestHelp || busy || agentBlocks || pending || conflict || automaticInstruction.current.has(step.id)) return;
    automaticInstruction.current.add(step.id); void perform("request_help");
  }, [session?.version, session?.status, step?.id, session?.delivery, busy, agentBlocks, pending, conflict]);

  useEffect(() => {
    const delivery = session?.delivery, element = helpElement.current;
    if (!delivery || !deliveryFullyShown || delivery.status !== "issued" || !element || session?.status !== "active" || busy || agentBlocks || pending || conflict || acknowledged.current.has(delivery.deliveryId)) return;
    let frame = 0;
    const bodyIsVisible = () => {
      let hidden = !!element.closest('[hidden], [inert], [aria-hidden="true"]');
      for (let ancestor: HTMLElement | null = element; ancestor && !hidden; ancestor = ancestor.parentElement) {
        const style = window.getComputedStyle(ancestor);
        hidden = style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0;
      }
      return lessonBodyVisible({ visibility: document.visibilityState, hidden,
        rect: element.getBoundingClientRect(), viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
    };
    const markShown = () => {
      if (frame || !bodyIsVisible() || acknowledged.current.has(delivery.deliveryId)) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!bodyIsVisible() || lock.current || acknowledged.current.has(delivery.deliveryId)) return;
        acknowledged.current.add(delivery.deliveryId);
        void perform("ack_help");
      });
    };
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) markShown(); }, { threshold: [0, 0.05, 0.1, 0.25, 0.5, 0.75, 1] });
    observer.observe(element);
    const visible = () => markShown();
    document.addEventListener("visibilitychange", visible);
    document.addEventListener("scroll", visible, { capture: true, passive: true });
    return () => { observer.disconnect(); document.removeEventListener("visibilitychange", visible); document.removeEventListener("scroll", visible, true); cancelAnimationFrame(frame); };
  }, [session?.delivery?.deliveryId, session?.delivery?.status, session?.status, session?.version, busy, agentBlocks, pending, conflict, deliveryFullyShown, deliveryIndex]);

  async function parentPreview() {
    if (!session) return;
    if (session.status === "active") {
      const saved = await perform("pause");
      if (!saved || saved.status !== "paused") return;
    }
    leaveSaved(); onNavigate(session.practice ? "/platform/learner" : session.purpose === "diagnostic" && session.preparationId ? preparationPath(studySetId, session.preparationId) : reviewedCoursePath(studySetId, session.courseId));
  }
  async function viewPractice() {
    if (!session) return;
    if (session.status === "active") { const saved = await perform("pause"); if (!saved || saved.status !== "paused") return; }
    leaveSaved(); onNavigate("/platform/learner");
  }

  if (loading) return <div className="lesson-classroom"><p role="status">正在恢复课堂…</p></div>;
  return <div className="lesson-classroom">
    <header className="lesson-header"><div><span className="cloud-field-hint">StudyC · {session?.practice ? session.practice.kind === "review" ? "隔一段时间，再试一试" : "跟着学习进度练一练" : session?.purpose === "diagnostic" ? "两道小图，了解起点" : "标准审核课件"}</span><h1>{session?.practice?.title ?? (session?.purpose === "diagnostic" ? "先试两道小图题" : "线段计数课堂")}</h1></div><div className="lesson-action-row">{session ? <button className="btn" disabled={busy || agentBlocks || !!pending || conflict} onClick={() => void parentPreview()}>{session.practice ? session.status === "active" ? "保存并返回学习卡" : "返回学习卡" : session.purpose === "diagnostic" ? session.status === "active" ? "保存并返回备课" : "返回家长备课" : session.status === "active" ? "保存并返回家长预览" : "返回家长预览"}</button> : <button className="btn" onClick={() => onNavigate(`/platform/studyset/${studySetId}/study-plan`)}>返回学习计划</button>}</div></header>
    {session?.practice ? <p className="lesson-notice">{session.practice.reason}{session.practice.freshness === "seen" ? " 这次会用见过的题练习，不计作新的独立验证。" : " 按自己的想法试一试，需要时仍可看提示。"}</p> : null}
    {error ? <div className="cloud-error" role="alert"><p>{error}</p>{!session ? <button className="btn" disabled={busy} onClick={() => void readLatest()}>重新读取课堂</button> : null}</div> : null}
    {notice ? <p className="lesson-notice" role="status">{notice}</p> : null}
    {storageWarning ? <p className="lesson-notice" role="alert">浏览器未能保留本机草稿。请先用“暂停并保存”保存到服务端，再关闭页面。</p> : null}
    {session?.purpose === "formal" && session.adaptation?.assessmentStatus === "no_fresh_question" ? <p className="lesson-notice" role="status">本次尚未独立验收。已经见过的图仍可用来练习，原来的作答和帮助记录都会保留。</p> : null}
    {pending ? <section className="lesson-reconcile"><h2>核对上次操作</h2><p>正在核对“{actionLabels[pending.action]}”，填写内容和原请求都已保留。结果未明时不继续推进。</p><div className="lesson-action-row"><button className="btn btn-black" disabled={busy} onClick={() => void reconcile()}>读取操作回执</button>{!conflict ? <button className="btn" disabled={busy} onClick={() => void execute(pending)}>按原请求重试</button> : null}</div></section> : null}
    {conflict ? <section className="lesson-reconcile"><h2>课堂在其他窗口有更新</h2><p>当前草稿保留，不能直接覆盖新版本。</p><button className="btn" disabled={busy} onClick={() => void readLatest()}><RefreshCw size={15} />读取最新课堂（保留草稿）</button>{latest ? <><p>最新：{latest.status === "completed" ? "本次课堂已结束" : latest.currentStep?.title} · 版本 {latest.version}</p><div className="lesson-action-row">{latest.currentStep?.id === step?.id ? <button className="btn btn-black" onClick={() => adoptLatest(true)}>保留草稿，按最新版本继续</button> : null}<button className="btn" onClick={() => adoptLatest(false)}>采用最新课堂，保留旧草稿</button></div></> : null}</section> : null}
    {session?.status === "completed" ? <section className="lesson-finished"><h2 ref={finishHeading} tabIndex={-1}>{session.practice ? "这次练习记录已保存" : session.purpose === "diagnostic" ? "两道起点记录已保存" : "本次记录已保存"}</h2><p>{session.practice ? "答题表现会回到学习卡。完成练习并不等于完全掌握，已经做到的部分和还需验证的目标都会保留。" : session.purpose === "diagnostic" ? "请把页面交回家长，继续查看课程安排。没有完成的部分也会如实保留，不会自动记成答错。" : "可以请家长查看原始记录。完成课堂不等于已经掌握，后续还需要新的作答证据。"}</p><button className="btn btn-black" onClick={() => { leaveSaved(); onNavigate(session.practice ? "/platform/learner" : session.purpose === "diagnostic" && session.preparationId ? preparationPath(studySetId, session.preparationId) : lessonPath(studySetId, sessionId, "record")); }}>{session.practice ? "回学习卡看看" : session.purpose === "diagnostic" ? "返回家长备课，查看课程安排" : "请家长查看本次记录"}</button></section> : null}
    {session?.status === "paused" ? <section className="lesson-paused"><h2 ref={pauseHeading} tabIndex={-1}>课堂已暂停</h2><p>草稿与进度已经保存，会从同一步继续。</p>{selectedEndpoint ? <p className="cloud-field-hint">尚未配成线段的单个位置选择保留在本机。</p> : null}{<label>现在能陪孩子到哪里？<select aria-label="现在能陪孩子到哪里？" value={resumeAdult} onChange={(event) => setResumeAdult(event.target.value as AdultAvailability | "")}><option value="">确认这次的实际陪伴情况</option>{Object.entries(adultAvailabilityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}<button className="btn btn-black" disabled={busy || agentBlocks || !!pending || conflict || !session.capabilities.canResume || (!!(session.purpose || session.practice) && !resumeAdult)} onClick={() => void perform("resume")}>继续这一节课</button></section> : null}
    {step && session ? <>
      <section className="lesson-task"><p className="cloud-field-hint">第 {session.stepIndex + 1} 步 / {session.stepCount} 步 · 可以分次完成</p><h2 ref={taskHeading} tabIndex={-1}>{step.title}</h2><div className={`lesson-prompt lesson-prompt-${density}`} aria-label="题目说明">{promptParts.map((part, index) => <p key={index} className="lesson-prewrap">{part}</p>)}</div>{step.presentation?.readingSupport !== "self_read" && step.presentation ? <p className="cloud-field-hint">可以请陪学的大人逐字读题；额外讲方法或答案请另行记录。</p> : null}
        {session.delivery ? <div className="lesson-delivery" aria-label={session.delivery.kind === "instruction" ? "本步讲解" : "本步帮助"}><h3>{session.delivery.kind === "instruction" ? "一起看这一步" : "这一步的帮助"}</h3>{session.delivery.kind === "instruction" && step.graph ? <SegmentDiagram graph={step.graph} caption="这一步的图" /> : null}<p ref={helpElement} tabIndex={-1} className="lesson-prewrap">{deliveryParts[deliveryIndex]}</p>{deliveryParts.length > 1 ? <ReadingNavigation index={deliveryIndex} count={deliveryParts.length} label="讲解" onPage={readingPage} /> : null}<p className="cloud-field-hint">{!deliveryFullyShown && session.delivery.status === "issued" ? "讲解还未看完；最后一段实际显示后，才会保存整段帮助的显示记录。" : lessonDeliveryStatus(session.delivery.status)}</p></div> : null}
        <LessonAnswerEditor key={step.id} step={step} draft={draft} onChange={edit} selectedEndpoint={selectedEndpoint} onSelectedEndpoint={selectEndpoint} disabled={frozen} graphAlreadyShown={session.delivery?.kind === "instruction" && !!step.graph} />
        <div className="lesson-action-row"><button className="btn btn-black" disabled={frozen || !session.capabilities.canSubmit} onClick={() => void perform("submit")}>{session.attempts.some((attempt) => attempt.questionId === step.questionId) ? "保存这次订正" : "提交这次记录"}</button><button className="btn" disabled={frozen || !session.capabilities.canRequestHelp} onClick={() => void perform("request_help")}>{agentEnabled ? "直接看标准提示" : "我需要一点帮助"}</button></div>
      </section>
      {session.feedback ? <section className="lesson-feedback" aria-label="本次提交反馈"><h2>本次记录</h2><p>{session.feedback.text}</p><ul>{Object.entries(session.feedback.checks).map(([key, value]) => <li key={key}>{checkLabels[key] ?? key}：{statuses[value] ?? value}</li>)}</ul><p className="cloud-field-hint">订正会另存一条，第一次回答仍然保留。</p></section> : null}
      {session.conceptClarification ? <section className="lesson-own-answer" aria-label="额外概念核查"><h2>再确认一个想法</h2><p className="lesson-prompt">{session.conceptClarification.prompt}</p>{session.capabilities.canClarifyConcept ? <><label>这句核查时，大人提供了什么帮助？<select value={clarificationAdult} onChange={(event) => setClarificationAdult(event.target.value as AdultHelp)}>{Object.entries(adultHelpLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><div className="lesson-action-row"><button className="btn" disabled={frozen} onClick={() => clarify("yes")}>算一条</button><button className="btn" disabled={frozen} onClick={() => clarify("no")}>不算</button><button className="btn" disabled={frozen} onClick={() => clarify("unsure")}>还不确定</button></div><p className="cloud-field-hint">这是单独留下的想法，刚才的第一次回答不会被改掉。</p></> : <p>已记录：{session.conceptClarification.answer === "yes" ? "算一条" : session.conceptClarification.answer === "no" ? "不算" : session.conceptClarification.answer === "unsure" ? "还不确定" : "暂未留下选择"}。</p>}</section> : null}
      {session.attempts.filter((attempt) => attempt.questionId === step.questionId).length ? <details className="lesson-attempts"><summary>查看本步首次回答与订正</summary>{session.attempts.filter((attempt) => attempt.questionId === step.questionId).map((attempt) => <article key={attempt.id}><h3>{attempt.first ? "第一次回答" : `第 ${attempt.number} 次记录`}</h3><p>端点对：{attempt.response.pairs.map((pair) => `${pair.from}${pair.to}`).join("、") || "未留下"}；总数：{attempt.response.total ?? "未填写"}</p>{attempt.response.text ? <p className="lesson-prewrap">{attempt.response.text}</p> : null}<p>成人帮助：{adultHelpLabels[attempt.helpSnapshot.adultHelp]}</p></article>)}</details> : null}
      <footer className="lesson-footer"><div className="lesson-action-row"><button className="btn" disabled={frozen || !session.capabilities.canPause} onClick={() => void perform("pause")}><Pause size={16} />暂停并保存</button>{session.capabilities.canSkip ? <button className="btn" disabled={frozen} onClick={() => void perform("skip")}>这一步先放下</button> : null}<button className="btn btn-black" disabled={frozen || session.delivery?.kind === "instruction" && !deliveryFullyShown || dirty || !session.capabilities.canNext} onClick={() => void perform("next")}>{session.stepIndex === session.stepCount - 1 ? "保存并结束本次课堂" : session.delivery?.kind === "instruction" && !session.attempts.length ? "看过讲解，下一步" : "下一步"}</button></div>{dirty ? <p className="cloud-field-hint">这份修改还未提交；可以提交记录，或暂停保存草稿。</p> : null}</footer>
    </> : null}
    {session ? <Suspense fallback={null}><LessonTeachingPanel studySetId={studySetId} session={session} disabled={busy || agentBusy || !!pending || conflict}
      onEnabled={setAgentEnabled} onPending={setAgentPending} onViewPractice={()=>void viewPractice()}
      acquire={() => { if (lock.current || pending) return false; lock.current = true; setAgentBusy(true); return true; }}
      release={() => { lock.current = false; setAgentBusy(false); }}
      onConflict={() => { setConflict(true); setNotice("小C请求遇到课堂版本变化。作答草稿保留，请读取最新课堂后选择怎样继续。"); }}
      onAccepted={(result, operation) => {
        if (result.session.version < session.version) { setNotice("原应用已核对，当前课堂更新，继续保留眼前的草稿。"); return; }
        if (result.status === "stale") { setLatest(result.session); setConflict(true); setNotice("课堂已变化，这次没有再次应用旧建议。原有帮助记录和作答草稿仍保留，请核对最新课堂。"); return; }
        if (apply(result.session, { action: "request_help", stepId: operation.stepId, expectedVersion: operation.expectedSessionVersion, clientRequestId: operation.clientRequestId }, result.receipt.sessionVersion) && result.turn.deliveryId && result.session.delivery?.status === "issued" && result.session.delivery.deliveryId === result.turn.deliveryId) requestedDeliveryFocus.current = result.turn.deliveryId;
      }} /></Suspense> : null}
    {unsubmitted.length ? <section aria-label="本机旧步骤草稿"><details className="lesson-attempts"><summary>查看本机旧步骤草稿（未确认提交，{unsubmitted.length} 份）</summary><p>这些是此前步骤留在本机、尚未核对为正式提交的草稿，不会自动写入当前题目。请结合操作回执或家长原始记录核对。</p>{unsubmitted.map((cached) => <article key={cached.stepId}><h3>{cached.stepId} 本机旧草稿 · 原课堂版本 {cached.baseVersion}</h3><p className="cloud-field-hint">仅在此账户的本机浏览器保留；未确认为正式提交。</p><LocalDraftSummary draft={cached.draft} selectedEndpoint={cached.selectedEndpoint} /></article>)}</details></section> : null}
    {preserved.length ? <details className="lesson-attempts"><summary>查看保留的旧步骤草稿（{preserved.length} 份）</summary>{preserved.map((archive) => <article key={archive.archiveId}><h3>{archive.stepId} 旧草稿 · 原课堂版本 {archive.baseVersion}</h3><p className="cloud-field-hint">另存于 {new Date(archive.preservedAt).toLocaleString("zh-CN")}，仅在此账户的本机浏览器保留。</p><LocalDraftSummary draft={archive.draft} selectedEndpoint={archive.selectedEndpoint} /></article>)}</details> : null}
  </div>;
}

function ReadingNavigation({ index, count, label, onPage }: { index: number; count: number; label: string; onPage: (index: number) => void }) {
  return <div className="lesson-reading-navigation"><p className="cloud-field-hint">{label} · 第 {index + 1} / {count} 小段</p><div className="lesson-action-row"><button type="button" className="btn" disabled={index === 0} onClick={() => onPage(index - 1)}>回看上一段{label}</button>{index < count - 1 ? <button type="button" className="btn" onClick={() => onPage(index + 1)}>下一小段{label}</button> : <span className="cloud-field-hint">这部分已看到最后一段，仍可回看。</span>}</div></div>;
}

function LocalDraftSummary({ draft, selectedEndpoint }: { draft: LessonDraft; selectedEndpoint: string | null }) {
  return <><p>端点对：{draft.pairs.map((pair) => `${pair.from}${pair.to}`).join("、") || "未留下"}</p><p>总数：{draft.total ?? "未填写"}</p>{selectedEndpoint ? <p>尚未配对的位置：{selectedEndpoint}</p> : null}{draft.endpointIds.length ? <p>选作两端：{draft.endpointIds.join("、")}</p> : null}{draft.betweenIds.length ? <p>选作中间：{draft.betweenIds.join("、")}</p> : null}{draft.choice ? <p>判断：{draft.choice === "same" ? "同一条线段" : "不同线段"}</p> : null}{draft.groupCounts.length ? <p>各组记录：{draft.groupCounts.map((group) => `${group.startId} 组 ${group.count ?? "未填"}`).join("；")}</p> : null}<p className="lesson-prewrap">{draft.text}</p><p>成人帮助：{adultHelpLabels[draft.adultHelp]}</p>{draft.pairEvents.length ? <details><summary>选择与移除顺序</summary><ol>{draft.pairEvents.map((event, index) => <li key={index}>{event.kind === "add" ? "添加" : "移除"} {event.from}{event.to}</li>)}</ol></details> : null}</>;
}
