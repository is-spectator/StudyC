import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, CheckCircle2, LoaderCircle, RefreshCw } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import { createLearnerApi, type Learner } from "./learner-api";
import { createReviewedCourseApi, type CourseSummary, type ParentCourseStep, type ParentCourseView } from "./reviewed-course-api";
import { clearCourseIntent, readCourseIntent, writeCourseIntent, type CourseIntent } from "./reviewed-course-intent";
import { reviewedCoursePath, reviewedCourseSelection } from "./reviewed-course-route";
import SegmentDiagram from "./SegmentDiagram";
import { preparationPath } from "./preparation-route";
const LessonStartButton = lazy(() => import("./LessonStartButton"));

type Props = {
  studySetId: string;
  path: string;
  onNavigate: (path: string) => boolean;
  onOpenLearnerCard: () => void;
  learnerRevision: number;
};
type CreateIntent = Extract<CourseIntent, { kind: "create" }>;
type ConfirmIntent = Extract<CourseIntent, { kind: "confirm" }>;
const message = (cause: unknown) => cause instanceof Error ? cause.message : "暂时没有完成，请重试。";
const kinds: Record<ParentCourseStep["kind"], string> = { diagnostic: "了解起点", teaching: "讲解示范", practice: "尝试练习", assessment: "独立新题", reflection: "说明过程", review: "下次复查" };
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function ReviewedCourses({ studySetId, path, onNavigate, onOpenLearnerCard, learnerRevision }: Props) {
  const { request } = useAuth();
  const api = useMemo(() => createReviewedCourseApi(request, studySetId), [request, studySetId]);
  const learnerApi = useMemo(() => createLearnerApi(request), [request]);
  const selection = reviewedCourseSelection(path, studySetId);
  const selectedId = selection.kind === "course" ? selection.courseId : null;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const base = `/platform/studyset/${studySetId}/study-plan`;
  const [items, setItems] = useState<CourseSummary[]>([]), [learner, setLearner] = useState<Learner | null>(null);
  const [listLoading, setListLoading] = useState(true), [learnerLoading, setLearnerLoading] = useState(true);
  const [listError, setListError] = useState(""), [learnerError, setLearnerError] = useState("");
  const [course, setCourse] = useState<ParentCourseView | null>(null), [detailLoading, setDetailLoading] = useState(false), [detailError, setDetailError] = useState("");
  const [createError, setCreateError] = useState(""), [confirmError, setConfirmError] = useState(""), [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0), [detailRevision, setDetailRevision] = useState(0);
  const [pendingCreate, setPendingCreate] = useState<CreateIntent | null>(() => {
    const intent = readCourseIntent(studySetId);
    return intent?.kind === "create" ? intent : null;
  });
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmIntent | null>(null);
  const [creating, setCreating] = useState(false), [confirming, setConfirming] = useState(false);
  const [createNeedsReview, setCreateNeedsReview] = useState(false), [confirmNeedsReview, setConfirmNeedsReview] = useState(false);
  const [parentReviewed, setParentReviewed] = useState(false);
  const lock = useRef(false), scope = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, [api]);

  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal;
    setListLoading(true); setLearnerLoading(true); setListError(""); setLearnerError("");
    void Promise.allSettled([
      api.list(signal).then((value) => { if (!signal.aborted) setItems(value); }).catch((cause) => { if (!signal.aborted) setListError(message(cause)); }).finally(() => { if (!signal.aborted) setListLoading(false); }),
      learnerApi.load(signal).then((value) => { if (!signal.aborted) setLearner(value); }).catch((cause) => { if (!signal.aborted) setLearnerError(message(cause)); }).finally(() => { if (!signal.aborted) setLearnerLoading(false); }),
    ]);
    return () => controller.abort();
  }, [api, learnerApi, revision, learnerRevision]);

  useEffect(() => {
    setCourse(null); setDetailError(""); setConfirmError(""); setParentReviewed(false); setConfirmNeedsReview(false);
    if (!selectedId) { setDetailLoading(false); setPendingConfirm(null); return; }
    const saved = readCourseIntent(studySetId, selectedId);
    setPendingConfirm(saved?.kind === "confirm" ? saved : null);
    const controller = new AbortController(), signal = controller.signal;
    setDetailLoading(true);
    void api.detail(selectedId, signal).then((value) => {
      if (signal.aborted) return;
      setCourse(value);
      if (value.status === "confirmed") { clearCourseIntent(studySetId, selectedId); setPendingConfirm(null); }
    }).catch((cause) => { if (!signal.aborted) setDetailError(message(cause)); }).finally(() => { if (!signal.aborted) setDetailLoading(false); });
    return () => controller.abort();
  }, [api, selectedId, detailRevision, studySetId]);

  async function create() {
    if (lock.current || createNeedsReview || !learner?.id || learnerLoading) return;
    lock.current = true; setCreating(true); setCreateError(""); setNotice("");
    const intent: CreateIntent = pendingCreate ?? { kind: "create", input: { clientRequestId: crypto.randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: learner.version } };
    setPendingCreate(intent); writeCourseIntent(studySetId, intent);
    const signal = scope.current?.signal;
    try {
      const value = await api.create(intent.input, signal);
      if (signal?.aborted) return;
      clearCourseIntent(studySetId); setPendingCreate(null);
      setItems((previous) => [value, ...previous.filter((item) => item.id !== value.id)].slice(0, 100));
      if (selectedRef.current === null) {
        setNotice(value.status === "confirmed" ? "已核对这份已确认的样板课程。" : "样板课程已保存为草稿，请查看完整预览后确认。");
        onNavigate(reviewedCoursePath(studySetId, value.id));
      }
    } catch (cause) {
      if (signal?.aborted) return;
      setCreateError(message(cause));
      if (cause instanceof AuthApiError && cause.status === 409) setCreateNeedsReview(true);
    } finally {
      lock.current = false;
      if (!signal?.aborted) setCreating(false);
    }
  }

  async function reviewLearner() {
    if (lock.current) return;
    lock.current = true; setLearnerLoading(true); setLearnerError("");
    const signal = scope.current?.signal;
    try {
      const value = await learnerApi.load(signal);
      if (signal?.aborted) return;
      setLearner(value);
      clearCourseIntent(studySetId); setPendingCreate(null); setCreateNeedsReview(false); setCreateError("");
      setNotice(value.id ? "已核对最新学习卡。再次创建会采用这一版本和新的请求。" : "请先保存一张孩子学习卡，未知信息可以留空。");
    } catch (cause) { if (!signal?.aborted) setLearnerError(message(cause)); }
    finally { lock.current = false; if (!signal?.aborted) setLearnerLoading(false); }
  }

  async function confirm() {
    if (lock.current || !course || course.status !== "draft" || !parentReviewed || confirmNeedsReview) return;
    lock.current = true; setConfirming(true); setConfirmError(""); setNotice("");
    const intent: ConfirmIntent = pendingConfirm ?? { kind: "confirm", courseId: course.id, input: { clientRequestId: crypto.randomUUID(), expectedVersion: course.version } };
    setPendingConfirm(intent); writeCourseIntent(studySetId, intent);
    const signal = scope.current?.signal;
    try {
      const value = await api.confirm(course.id, intent.input, signal);
      if (signal?.aborted) return;
      clearCourseIntent(studySetId, value.id);
      setItems((previous) => previous.map((item) => item.id === value.id ? value : item));
      if (selectedRef.current === value.id) {
        setCourse(value); setPendingConfirm(null);
        setNotice("课程已确认，可以进入这门标准课的专注课堂。");
      }
    } catch (cause) {
      if (signal?.aborted || selectedRef.current !== course.id) return;
      setConfirmError(message(cause));
      if (cause instanceof AuthApiError && cause.status === 409) setConfirmNeedsReview(true);
    } finally { lock.current = false; if (!signal?.aborted) setConfirming(false); }
  }

  function reloadCourse() {
    if (confirmNeedsReview && selectedId) { clearCourseIntent(studySetId, selectedId); setPendingConfirm(null); }
    setDetailRevision((value) => value + 1);
  }

  if (selection.kind === "invalid") return <section className="reviewed-courses"><div className="cloud-error" role="alert"><h2>课程链接无效</h2><p>请从学习计划中的样板课程列表重新打开。</p><button className="btn" onClick={() => onNavigate(base)}>返回学习计划</button></div></section>;
  if (selectedId) return <section className="reviewed-courses" aria-label="样板课程家长预览">
    <button className="btn" disabled={confirming} onClick={() => onNavigate(base)}>返回学习计划</button>
    {detailLoading ? <p role="status"><LoaderCircle size={16} className="study-auth-spinner" /> 正在读取课程预览…</p> : null}
    {detailError ? <div className="cloud-error" role="alert"><p>{detailError}</p><button className="btn" onClick={reloadCourse}><RefreshCw size={15} />重新读取课程</button></div> : null}
    {course ? <>
      <header className="reviewed-course-heading"><div><span className="reviewed-course-source">{course.preview.adaptivePlan ? "审核样板 · 按本次起点安排" : "标准审核样板"}</span><h1>{course.title}</h1></div><span className="reviewed-course-status">{course.status === "confirmed" ? "已确认" : "待家长确认"}</span></header>
      <p className="cloud-field-hint">{course.preview.adaptivePlan ? "已结合本次安排与可核对的起点记录选择审核活动；" : "这是预先审核的线段课，尚未自动个性化；"}采用孩子学习卡 v{course.learnerCardVersion} 作为建课记录。本课不是从当前上传资料自动生成。</p>
      {course.preparationId ? <button className="btn" onClick={() => onNavigate(preparationPath(studySetId, course.preparationId!))}>返回这次备课安排</button> : null}
      <p className="reviewed-course-note">以下为家长预览，包含教学讲解和答案。独立新题时不要让孩子照看本页。</p>
      <section className="reviewed-course-section"><h2>这节课要学会什么</h2><p>{course.preview.goal}</p><h3>开始前需要什么</h3><ul>{course.preview.prerequisites.map((item, index) => <li key={index}>{item}</li>)}</ul></section>
      <section className="reviewed-course-section"><h2>今天怎样安排</h2><p>参考 {course.preview.estimatedMinutes} 分钟，可以拆开完成。{course.preview.adaptivePlan ? "下面只列这次选中的活动，不要求做完整个题库。" : "原题 G04 可以延后，其他活动只按说明选用。"}</p><p className="reviewed-course-note">{course.preview.adaptationNote}</p><h3>需要家长怎样参与</h3><ul>{course.preview.adultSupport.map((item, index) => <li key={index}>{item}</li>)}</ul></section>
      {course.preview.adaptivePlan ? <section className="reviewed-course-section" aria-label="本次课程安排依据"><h2>为什么这样安排</h2><ul>{course.preview.adaptivePlan.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>{course.preview.adaptivePlan.preservedEvidence.length ? <><h3>这次保留已经观察到的部分</h3><ul>{course.preview.adaptivePlan.preservedEvidence.map((evidence, index) => <li key={index}>{evidence.observation}</li>)}</ul></> : null}<h3>新题检验还需要什么</h3><p>{course.preview.adaptivePlan.assessment.reason}</p><p className="cloud-field-hint">{course.preview.adaptivePlan.assessment.status === "available" ? "已安排新图，但还没有孩子本次的独立首次作答。" : "本次尚未独立验收。"} {course.preview.adaptivePlan.conclusion}</p><details><summary>查看证据题号与这次省略的活动</summary><p>起点记录：{course.preview.adaptivePlan.evidenceRefs.map((ref) => `${ref.questionId} ${ref.kind === "clarification" ? "补充核查" : "首次作答"}`).join("、") || "暂时没有可用的独立起点证据"}</p><ul>{course.preview.adaptivePlan.skippedSteps.map((step) => <li key={step.questionId}>{step.questionId}：{step.reason}</li>)}</ul></details></section> : null}
      <section className="reviewed-course-section"><h2>参考主线 · 可拆开完成</h2><ol className="reviewed-course-steps">{course.preview.recommendedQuestionIds.map((questionId) => <CourseStep key={questionId} step={course.preview.steps.find((step) => step.questionId === questionId)!} steps={course.preview.steps} />)}</ol></section>
      {([ ["support", "按需补救与分项核查"], ["alternative", "替换活动"], ["followup", "下次复查"] ] as const).filter(([usage]) => !course.preview.adaptivePlan || course.preview.steps.some((step) => step.usage === usage)).map(([usage, label]) => <details className="reviewed-course-group" key={usage}><summary>{label} · {course.preview.steps.filter((step) => step.usage === usage).length} 项</summary><ol className="reviewed-course-steps">{course.preview.steps.filter((step) => step.usage === usage).map((step) => <CourseStep key={step.id} step={step} steps={course.preview.steps} />)}</ol></details>)}
      <section className="reviewed-course-confirm" aria-label="家长确认课程">
        {course.status === "confirmed" ? <><h2><CheckCircle2 size={20} />课程已确认</h2><p>已保存这份审核课程的内容版本，按预览中的本次活动进行，可以分次完成。</p><p className="cloud-field-hint">确认时间：{course.confirmedAt ? date(course.confirmedAt) : ""} · 内容版本 v{course.version}</p><Suspense fallback={<p role="status">正在准备课堂入口…</p>}><LessonStartButton key={course.id} studySetId={studySetId} courseId={course.id} preparationId={course.preparationId} adaptivePlan={course.preview.adaptivePlan} onNavigate={onNavigate} /></Suspense></> : <><h2>确认这份课程</h2><label><input type="checkbox" checked={parentReviewed} disabled={confirming} onChange={(event) => setParentReviewed(event.target.checked)} />我已看过本课目标、参考步骤与家长参与方式，确认保留这份课程。</label><p className="cloud-field-hint">数学内容由样板审核流程负责，不需要家长逐题计算质检。确认后可以交给孩子开始，实际作答与帮助会分别记录。</p><button className="btn btn-black" disabled={!parentReviewed || confirming || confirmNeedsReview} onClick={() => void confirm()}>{confirming ? "正在确认…" : pendingConfirm ? "按原请求重试确认" : "确认课程"}</button></>}
        {confirmError ? <div className="cloud-error" role="alert"><p>{confirmError}</p>{confirmNeedsReview ? <button className="btn" onClick={reloadCourse}>重新读取课程后再核对</button> : <p>结果尚未核对时，可按原请求重试；刷新也会保留待核对请求。</p>}</div> : null}
      </section>
    </> : null}
    {notice ? <p role="status" className="cloud-field-hint">{notice}</p> : null}
  </section>;

  return <section className="reviewed-courses reviewed-course-library" aria-label="线段计数样板课">
    <header className="reviewed-course-heading"><div><span className="reviewed-course-source">标准审核样板</span><h2><BookOpen size={22} />线段计数样板课</h2></div></header>
    <p>从审核线段样板开始，沿用孩子情况，可先试两道小图，再预览今天这一小课。</p><p className="cloud-field-hint">当前使用审核样板，尚未读取上传资料。数学起点来自实际记录，家长描述不会直接当成学情。</p><div className="preparation-entry"><button className="btn btn-black" onClick={() => onNavigate(preparationPath(studySetId, "new"))}>为孩子备课</button><p className="cloud-field-hint">沿用学习卡 → 可选起点小题 → 预览确认 → 交给孩子</p></div><h3>标准固定主线</h3>
    {learnerLoading ? <p role="status">正在核对孩子学习卡…</p> : null}
    {learnerError ? <div className="cloud-error" role="alert"><p>{learnerError}</p><button className="btn" onClick={() => setRevision((value) => value + 1)}>重新读取学习卡</button></div> : null}
    {!learnerLoading && !learnerError && !learner?.id ? <div className="reviewed-course-note"><p>先保存一张孩子学习卡，未知信息可以留空。不会预置模拟学情。</p><button className="btn btn-black" onClick={onOpenLearnerCard}>打开孩子学习卡</button></div> : null}
    {learner?.id && !learnerError ? <div className="reviewed-course-create"><p className="cloud-field-hint">本次记录孩子学习卡 v{pendingCreate?.input.expectedLearnerVersion ?? learner.version}；能力状态不会因创建课程而改变。</p>{pendingCreate ? <p className="reviewed-course-note">上次创建请求仍待核对。重试会沿用原请求，避免再次创建一份。{pendingCreate.input.expectedLearnerVersion !== learner.version ? `当前学习卡已是 v${learner.version}；先核对原请求的结果，再按新卡另建。` : ""}</p> : null}<button className="btn btn-black" disabled={creating || learnerLoading || createNeedsReview} onClick={() => void create()}>{creating ? "正在创建草稿…" : pendingCreate ? "按原请求重试创建" : "创建样板课草稿"}</button></div> : null}
    {createError ? <div className="cloud-error" role="alert"><p>{createError}</p>{createNeedsReview ? <button className="btn" disabled={learnerLoading} onClick={() => void reviewLearner()}>核对最新学习卡后重新创建</button> : <p>请按原请求重试创建；刷新后也可以继续核对。</p>}</div> : null}
    {notice ? <p role="status" className="cloud-field-hint">{notice}</p> : null}
    <h3>已建样板课程</h3>
    {listLoading ? <p role="status">正在读取课程列表…</p> : null}
    {listError ? <div className="cloud-error" role="alert"><p>{listError}</p><button className="btn" onClick={() => setRevision((value) => value + 1)}>重新读取课程列表</button></div> : null}
    {!listLoading && !listError && items.length === 0 ? <p className="cloud-field-hint">还没有样板课程。创建草稿后会出现在这里。</p> : null}
    <ul className="reviewed-course-cards">{items.map((item) => <li key={item.id}><div><strong>{item.title}</strong><p className="cloud-field-hint">{item.status === "confirmed" ? "已确认 · 可交给孩子" : "草稿 · 待家长预览确认"} · 学习卡 v{item.learnerCardVersion} · {date(item.createdAt)}</p></div><button className="btn" onClick={() => onNavigate(reviewedCoursePath(studySetId, item.id))}>查看课程预览</button></li>)}</ul>
  </section>;
}

function CourseStep({ step, steps }: { step: ParentCourseStep; steps: ParentCourseStep[] }) {
  const contexts = step.contextQuestionIds.filter((id) => steps.some((candidate) => candidate.questionId === id));
  return <li className="reviewed-course-step"><article>
    <div className="reviewed-course-step-title"><span>{step.questionId} · {kinds[step.kind]}</span><h3>{step.title}</h3></div>
    {contexts.length ? <p className="reviewed-course-note">沿用已选择的 {contexts.join(" 或 ")} 图，不是另一道独立新图。</p> : null}
    <h4>孩子看到或听到</h4><p className="reviewed-course-script">{step.childPrompt}</p>
    {step.graph ? <SegmentDiagram graph={step.graph} caption={`${step.questionId} 题图`} /> : null}
    {step.usesPreviousGraph ? contexts.map((questionId, index) => {
      const related = steps.find((candidate) => candidate.questionId === questionId);
      if (!related?.graph) return null;
      return index === 0 ? <SegmentDiagram key={questionId} graph={related.graph} caption={`参考主线沿用 ${questionId} 的图`} /> : <details className="reviewed-course-context" key={questionId}><summary>若改用 {questionId}，查看对应图（两题选一）</summary><SegmentDiagram graph={related.graph} caption={`替换为 ${questionId} 时沿用的图`} /></details>;
    }) : null}
    {step.scaffold ? <div className="reviewed-course-scaffold"><p className="cloud-field-hint">课堂记录表预览 · 此页仅供查看，不可作答</p><table><thead><tr><th scope="col">起点</th><th scope="col">找到的线段</th><th scope="col">本组条数</th></tr></thead><tbody>{step.scaffold.startLabels.map((label) => <tr key={label}><th scope="row">{label}</th><td>待课堂记录</td><td>待课堂记录</td></tr>)}</tbody></table></div> : null}
    <h4>家长怎样参与</h4><p className="reviewed-course-script">{step.parentScript}</p>
    <h4>为什么选这一步</h4><p className="reviewed-course-script">{step.reason}</p>
  </article></li>;
}
