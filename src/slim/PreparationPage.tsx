import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import { captureStorageSession } from "../lib/account-storage";
import { createLearnerApi, type Learner } from "./learner-api";
import { createPreparationApi, type PreparationView } from "./preparation-api";
import { clearPreparationIntent, readPreparationIntent, readPreparationSettings, savePreparationIntent, savePreparationSettings, type PreparationIntent } from "./preparation-local";
import { initialPreparationSettings, learnerAgeLabel, parsePreparationSettingsDraft, preparationSettingsDraft, adultAvailabilityLabels, type PreparationSettingsDraft } from "./preparation-settings";
import { preparationPath } from "./preparation-route";
import { reviewedCoursePath } from "./reviewed-course-route";
import { lessonPath } from "./lesson-route";
import PreparationSettingsEditor from "./PreparationSettingsEditor";
import { createLessonApi } from "./lesson-api";

type Props = { studySetId: string; preparationId: string | null; onNavigate: (path: string) => boolean; onOpenLearnerCard: () => void; learnerRevision: number };
const message = (cause: unknown) => cause instanceof Error ? cause.message : "这次操作尚未确认，你的填写和原请求仍保留。";
const reading = { self_read: "能自己读题", adult_read: "需要大人读题" };
export default function PreparationPage({ studySetId, preparationId, onNavigate, onOpenLearnerCard, learnerRevision }: Props) {
  const { request } = useAuth(), api = useMemo(() => createPreparationApi(request, studySetId), [request, studySetId]), learnerApi = useMemo(() => createLearnerApi(request), [request]), lessonApi = useMemo(() => createLessonApi(request, studySetId), [request, studySetId]);
  const [learner, setLearner] = useState<Learner | null>(null), [preparation, setPreparation] = useState<PreparationView | null>(null), [items, setItems] = useState<PreparationView[]>([]);
  const [draft, setDraft] = useState(() => readPreparationSettings(studySetId) ?? initialPreparationSettings());
  const [pending, setPending] = useState(() => readPreparationIntent(studySetId, preparationId));
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [needsReview, setNeedsReview] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [storageWarning, setStorageWarning] = useState(false), [revision, setRevision] = useState(0);
  const [diagnosticStatus, setDiagnosticStatus] = useState<"active" | "paused" | "completed" | null>(null), [rechecked, setRechecked] = useState(false);
  const scope = useRef<AbortController | null>(null), lock = useRef(false), touched = useRef(!!readPreparationSettings(studySetId));
  useEffect(() => { const c = new AbortController(); scope.current = c; return () => c.abort(); }, [api]);
  useEffect(() => {
    const c = new AbortController(); setLoading(true); setError("");
    void Promise.all([
      learnerApi.load(c.signal).then((value) => { if (c.signal.aborted) return; setLearner(value); if (!touched.current) setDraft(initialPreparationSettings(value.fields)); }),
      preparationId ? api.load(preparationId, c.signal).then(async (value) => { if (c.signal.aborted) return; setPreparation(value); setDiagnosticStatus(null); if (value.diagnostic) { const session = await lessonApi.load(value.diagnostic.sessionId, c.signal); if (!c.signal.aborted) setDiagnosticStatus(session.status); } }) : api.list(c.signal).then((value) => { if (!c.signal.aborted) setItems(value); }),
    ]).then(() => { if (!c.signal.aborted) setRechecked(true); }).catch((cause) => { if (!c.signal.aborted) setError(message(cause)); }).finally(() => { if (!c.signal.aborted) setLoading(false); });
    return () => c.abort();
  }, [api, learnerApi, lessonApi, preparationId, learnerRevision, revision]);
  function edit(value: PreparationSettingsDraft) { touched.current = true; setDraft(value); setStorageWarning(!savePreparationSettings(studySetId, value)); }
  async function execute(intent: PreparationIntent) {
    if (lock.current) return;
    const other = readPreparationIntent(studySetId, preparationId);
    if (other && other.input.clientRequestId !== intent.input.clientRequestId) { setPending(other); setError("另一个窗口留有未核对的备课请求。请先核对原请求，当前填写仍保留。"); return; }
    if (!savePreparationIntent(intent)) { setError("本机暂时无法保留原请求，尚未发送。请释放浏览器存储后再试；填写仍留在当前页面。"); return; }
    lock.current = true; setBusy(true); setError(""); setNotice(""); setPending(intent);
    const signal = scope.current?.signal, stillAccount = captureStorageSession();
    try {
      if (intent.kind === "create") {
        const result = await api.create(intent.input, signal); if (signal?.aborted || !stillAccount()) return;
        clearPreparationIntent(intent); setPending(null); onNavigate(preparationPath(studySetId, result.preparation.id));
      } else if (intent.kind === "diagnostic") {
        const result = await api.diagnostic(intent.preparationId, intent.input, signal); if (signal?.aborted || !stillAccount()) return;
        clearPreparationIntent(intent); setPending(null); onNavigate(lessonPath(studySetId, result.session.id));
      } else {
        const result = await api.build(intent.preparationId, intent.input, signal); if (signal?.aborted || !stillAccount()) return;
        clearPreparationIntent(intent); setPending(null); onNavigate(reviewedCoursePath(studySetId, result.course.id));
      }
    } catch (cause) {
      if (signal?.aborted || !stillAccount()) return;
      setError(message(cause));
      if (cause instanceof AuthApiError && cause.status === 409) { setNeedsReview(true); setRechecked(false); setNotice("课堂或学习卡已有变化。先重新读取核对，当前填写和原请求没有被覆盖。"); }
      else if (cause instanceof AuthApiError && [400, 403, 404, 422].includes(cause.status)) { clearPreparationIntent(intent); setPending(null); }
      else setNotice("这次结果尚未确认。请按原请求重试；刷新后也会保留同一次请求。");
    } finally { lock.current = false; if (!signal?.aborted && stillAccount()) setBusy(false); }
  }
  function create() {
    if (!learner?.id || busy || needsReview) return;
    const settings = parsePreparationSettingsDraft(draft);
    if (!settings) { setError("请选择今天的陪伴情况，并填写 5～60 分钟的可用时间。"); return; }
    void execute(pending ?? { schema: 1, setId: studySetId, preparationId: null, kind: "create", input: { clientRequestId: crypto.randomUUID(), expectedLearnerVersion: learner.version, settings } });
  }
  function action(kind: "diagnostic" | "build") {
    if (!preparation || busy || needsReview) return;
    void execute(pending ?? { schema: 1, setId: studySetId, preparationId: preparation.id, kind, input: { clientRequestId: crypto.randomUUID(), expectedVersion: preparation.version } });
  }
  function adoptLatest() {
    if (pending) clearPreparationIntent(pending); setPending(null); setNeedsReview(false); setError(""); setNotice("已采用刚读取的版本，原来的填写仍保留。再次操作会使用新的请求编号。");
  }
  function adjust(skipDiagnostic = false) {
    if (preparation) savePreparationSettings(studySetId, preparationSettingsDraft({ ...preparation.settings, ...(skipDiagnostic ? { diagnosticMode: "skip" as const } : {}) }));
    onNavigate(preparationPath(studySetId, "new"));
  }
  const requiresAdult = learner?.fields.readingSupport !== "self_read";
  const canDiagnose = !!preparation && (!requiresAdult || preparation.settings.adultAvailability === "present");
  const canBuild = !!preparation && (preparation.settings.diagnosticMode === "skip" || diagnosticStatus === "completed");
  return <section className="reviewed-courses preparation-page" aria-label="为孩子备课">
    <button className="btn" disabled={busy} onClick={() => onNavigate(`/platform/studyset/${studySetId}/study-plan`)}>返回学习计划</button>
    <header className="reviewed-course-heading"><div><span className="reviewed-course-source">审核线段样板 · 可分次完成</span><h1>{preparation ? "继续为孩子备课" : "为孩子备课"}</h1></div></header>
    <p>先看孩子怎样找线段，再安排这一小课。它会练两端、跨过标记的长段、重复计数或汇总中的当前需要。</p>
    <p className="reviewed-course-note">这次使用已经审核的线段样板，尚未读取本学习集里的上传资料。资料自动建课会在后续阶段开放。</p>
    <ol className="preparation-progress" aria-label="备课流程"><li>沿用孩子情况</li><li>可选两道小图题</li><li>家长预览并确认</li><li>交给孩子</li></ol>
    {loading ? <p role="status">正在恢复备课与孩子情况…</p> : null}
    {error ? <div className="cloud-error" role="alert"><p>{error}</p><button className="btn" disabled={busy || loading} onClick={() => setRevision((value) => value + 1)}>重新读取备课与学习卡（保留填写）</button></div> : null}
    {notice ? <p role="status" className="reviewed-course-note">{notice}</p> : null}
    {storageWarning ? <p role="alert" className="cloud-field-hint">当前修改未能留在本机，请保持页面打开，释放浏览器存储后再保存。</p> : null}
    {learner ? <section className="reviewed-course-section"><h2>孩子的情况，继续沿用</h2>{learner.id ? <><p>{learner.fields.nickname || "孩子"} · {learnerAgeLabel(learner.fields.ageMonths)} · {learner.fields.readingSupport ? reading[learner.fields.readingSupport] : "读题方式待确认"}</p><p className="cloud-field-hint">学习卡 v{learner.version}。年龄只调整句子和信息量；数学起点依靠实际作答。已有信息不用重填。</p><button className="btn" disabled={busy} onClick={onOpenLearnerCard}>今天孩子情况有变化，打开学习卡</button></> : <><p>先保存一张孩子学习卡。称呼、年龄等未知时可以留空，不用给数学能力打分。</p><button className="btn btn-black" onClick={onOpenLearnerCard}>在这里补充孩子学习卡</button></>}</section> : null}
    {!preparationId ? <section className="reviewed-course-section"><h2>只补充今天的安排</h2><PreparationSettingsEditor value={draft} onChange={edit} disabled={busy || !!pending} needsAdultReading={requiresAdult} /><button className="btn btn-black" disabled={loading || busy || needsReview || !learner?.id} onClick={create}>{busy ? "正在保存这次安排…" : pending ? "按原请求重试保存备课" : "保存这次安排，继续备课"}</button></section> : null}
    {preparation ? <>
      <section className="reviewed-course-section"><h2>这次安排已保存</h2><p>{preparation.settings.sessionMinutes} 分钟 · {adultAvailabilityLabels[preparation.settings.adultAvailability]} · {preparation.settings.diagnosticMode === "take" ? "先试两道小图题" : "这次跳过诊断，起点待观察"}</p><p className="cloud-field-hint">采用学习卡 v{preparation.learnerCardVersion}；调整安排会另存一份，保留这次的记录。</p><button className="btn" disabled={busy || !!pending} onClick={() => adjust()}>调整今天安排，另存一次备课</button></section>
      {pending && !needsReview ? <section className="lesson-reconcile"><h2>核对上次备课操作</h2><p>原请求已保留。重试不会重新创建诊断或课程。</p><button className="btn btn-black" disabled={busy} onClick={() => void execute(pending)}>{pending.kind === "diagnostic" ? "按原请求继续打开起点小题" : "按原请求继续整理课程"}</button></section> : null}
      {preparation.settings.diagnosticMode === "take" && preparation.status !== "built" ? <section className="reviewed-course-section"><h2>{diagnosticStatus === "completed" ? "起点记录已保存，接下来整理课程" : "先用两道小图了解起点"}</h2><p>孩子先用自己的办法试。可以指图或留下原话；家长只读题、忠实代记。不会因为没完成、暂停或需要读题就判能力差。</p>{!canDiagnose && diagnosticStatus !== "completed" ? <><p className="reviewed-course-note">孩子需要逐字读题，或读题方式尚未确认；有人能陪完时再开始小题。如果今天只备课，可以明确跳过诊断，另存一份安排，数学起点仍记为待观察。</p><button className="btn" disabled={busy || !!pending} onClick={() => adjust(true)}>这次跳过小题，另存备课安排</button></> : null}{diagnosticStatus !== "completed" ? <button className="btn btn-black" disabled={loading || busy || !!pending || needsReview || !canDiagnose} onClick={() => action("diagnostic")}>{preparation.diagnostic ? "继续查看这次起点小题" : "交给孩子，先试两道小图"}</button> : null}<p className="cloud-field-hint">完成后会直接回到这里，继续预览课程。请不要把家长答案预览交给孩子照看。</p></section> : null}
      {preparation.status === "built" && preparation.courseId ? <section className="reviewed-course-section"><h2>课程安排已经备好</h2>{preparation.adaptation ? <><ul>{preparation.adaptation.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul><p>{preparation.adaptation.assessment.reason}</p><p className="cloud-field-hint">这是本课安排，不是已经掌握的结论。</p></> : null}<button className="btn btn-black" onClick={() => onNavigate(reviewedCoursePath(studySetId, preparation.courseId!))}>继续预览并确认课程</button></section> : <section className="reviewed-course-section"><h2>整理成这次的小课</h2><p>只选择当前需要的审核活动；诊断不足时会明确保留待观察，不补造孩子的表现。</p>{!canBuild ? <p className="cloud-field-hint">先完成这次选择的两道小题，或在上方明确改为跳过诊断并另存安排，再整理课程。</p> : null}<button className="btn" disabled={loading || busy || !!pending || needsReview || !canBuild} onClick={() => action("build")}>整理这次课程安排，进入家长预览</button></section>}
    </> : null}
    {needsReview ? <section className="lesson-reconcile"><h2>核对后再继续</h2><p>请先点上方重新读取，比较学习卡版本与本次安排，再决定用最新状态重新操作。</p><button className="btn" disabled={busy || loading || !rechecked} onClick={adoptLatest}>保留填写，采用刚读取的版本继续</button></section> : null}
    {!preparationId && items.length ? <section className="reviewed-course-section"><h2>此前保留的备课</h2><ul className="reviewed-course-cards">{items.map((item) => <li key={item.id}><div><strong>{item.status === "built" ? "课程已备好" : item.status === "diagnosing" ? "起点小题已开始" : "当次安排已保存"}</strong><p className="cloud-field-hint">{item.settings.sessionMinutes} 分钟 · {new Date(item.createdAt).toLocaleString("zh-CN")}</p></div><button className="btn" disabled={busy} onClick={() => onNavigate(preparationPath(studySetId, item.id))}>继续这次备课</button></li>)}</ul></section> : null}
  </section>;
}
