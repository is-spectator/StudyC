import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, Route } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import PlansPanel from "../study/plans/PlansPanel";
import { studySetPath } from "../study/routes";
import type { MaterialSummary } from "../study/api";
import { GenerateDialog } from "./Dialogs";
import { errorText, jobError, type Build } from "./model";
import { reviewedCourseSelection } from "./reviewed-course-route";
import { lessonSelection } from "./lesson-route";
import { preparationSelection } from "./preparation-route";
import CourseEntry from './CourseEntry';
const ReviewedCourses = lazy(() => import("./ReviewedCourses"));
const LessonClassroom = lazy(() => import("./LessonClassroom"));
const LessonRecordPanel = lazy(() => import("./LessonRecordPanel"));
const PreparationPage = lazy(() => import("./PreparationPage"));
const LessonSetup = lazy(() => import("./LessonSetup"));

type Props = {
  studySetId: string;
  materials: MaterialSummary[];
  path: string;
  onNavigate: (path: string) => boolean;
  onOpenLearnerCard: () => void;
  learnerRevision: number;
};

export default function SlimPlans(props: Props) {
  const [showLegacy,setShowLegacy]=useState(false);
  const lesson = lessonSelection(props.path, props.studySetId);
  if (lesson.kind === "invalid") return <div className="cloud-error" role="alert"><p>课堂链接无效，请从已确认课程重新打开。</p><button className="btn" onClick={() => props.onNavigate(`/platform/studyset/${props.studySetId}/study-plan`)}>返回学习计划</button></div>;
  if (lesson.kind === "setup") return <Suspense fallback={<p role="status">正在准备孩子开课选择…</p>}><LessonSetup key={lesson.courseId} studySetId={props.studySetId} courseId={lesson.courseId} onNavigate={props.onNavigate} /></Suspense>;
  if (lesson.kind === "session") return <Suspense fallback={<p role="status">正在打开课堂…</p>}>{lesson.view === "record" ? <LessonRecordPanel key={lesson.sessionId} studySetId={props.studySetId} sessionId={lesson.sessionId} onNavigate={props.onNavigate} /> : <LessonClassroom key={lesson.sessionId} studySetId={props.studySetId} sessionId={lesson.sessionId} onNavigate={props.onNavigate} />}</Suspense>;
  const preparation = preparationSelection(props.path, props.studySetId);
  if (preparation.kind === "invalid") return <div className="cloud-error" role="alert"><p>备课链接无效，请从学习计划重新打开。</p><button className="btn" onClick={() => props.onNavigate(`/platform/studyset/${props.studySetId}/study-plan`)}>返回学习计划</button></div>;
  if (preparation.kind !== "none") return <Suspense fallback={<p role="status">正在打开连续备课…</p>}><PreparationPage key={preparation.kind === "new" ? "new" : preparation.preparationId} {...props} preparationId={preparation.kind === "new" ? null : preparation.preparationId} /></Suspense>;
  const selection = reviewedCourseSelection(props.path, props.studySetId);
  const params = new URLSearchParams(props.path.split("?")[1]);
  const dailyJob = params.has("slimJob");
  if (selection.kind === 'list' && !dailyJob && !params.has('planId')) return <>
    <CourseEntry onNavigate={props.onNavigate}/>
    <details className="reviewed-courses" open={showLegacy} onToggle={event=>setShowLegacy(event.currentTarget.open)}>
      <summary>已有资料计划与线段拓展课</summary>
      {showLegacy ? <><Suspense fallback={<p role="status">正在打开已有课程…</p>}><ReviewedCourses studySetId={props.studySetId} path={props.path} onNavigate={props.onNavigate} onOpenLearnerCard={props.onOpenLearnerCard} learnerRevision={props.learnerRevision}/></Suspense><DailyPlans {...props}/></> : null}
    </details>
  </>;
  return <>
    {!dailyJob || selection.kind !== "list" ? <Suspense fallback={<p role="status">正在打开样板课程…</p>}><ReviewedCourses studySetId={props.studySetId} path={props.path} onNavigate={props.onNavigate} onOpenLearnerCard={props.onOpenLearnerCard} learnerRevision={props.learnerRevision} /></Suspense> : null}
    {selection.kind === "list" ? <DailyPlans {...props} /> : null}
  </>;
}

function DailyPlans({
  studySetId,
  materials,
  path,
  onNavigate,
}: Props) {
  const auth = useAuth(),
    root = `/v1/study/sets/${studySetId}`,
    base = studySetPath(studySetId) + "/study-plan";
  const [generate, setGenerate] = useState(false),
    [build, setBuild] = useState<Build | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false);
  const [unfinished, setUnfinished] = useState<Build | null>(null);
  const [savedBuilds, setSavedBuilds] = useState<Build[]>([]);
  const request = useRef<string | null>(null),
    job = new URLSearchParams(path.split("?")[1]).get("slimJob");
  useEffect(() => {
    if (job) return;
    const c = new AbortController();
    void auth
      .request<{ items: Build[] }>(root + "/slim-plans", { signal: c.signal })
      .then((result) => {
        if (!c.signal.aborted) {
          setSavedBuilds(result.items);
          setError("");
          setUnfinished(
            result.items.find(
              (b) =>
                !b.planId &&
                [
                  "queued",
                  "running",
                  "succeeded",
                  "failed",
                  "interrupted",
                ].includes(b.job.status),
            ) ?? null,
          );
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      });
    return () => c.abort();
  }, [auth.request, root, job, revision]);
  useEffect(() => {
    if (!job) {
      setBuild(null);
      setError("");
      return;
    }
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await auth.request<{ build: Build }>(
          root + "/slim-plans/" + job,
          { signal: c.signal },
        );
        if (c.signal.aborted) return;
        setBuild(result.build);
        setError("");
        const current = result.build;
        if (current.job.status === "succeeded") {
          const saved = current.planId
            ? current
            : (
                await auth.request<{ build: Build }>(
                  root + "/slim-plans/" + job + "/save",
                  { method: "POST", body: {}, signal: c.signal },
                )
              ).build;
          if (!c.signal.aborted && saved.planId)
            onNavigate(base + "?planId=" + saved.planId);
        } else if (["queued", "running"].includes(current.job.status))
          timer = setTimeout(() => void load(), 1500);
      } catch (e) {
        if (!c.signal.aborted) setError(errorText(e));
      }
    };
    void load();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [auth.request, root, job, revision, onNavigate, base]);
  const selectedPlan = new URLSearchParams(path.split("?")[1]).get("planId"),
    selectedBuild = savedBuilds.find((b) => b.planId === selectedPlan);
  async function action(kind: "retry" | "cancel") {
    if (!build || busy) return;
    setBusy(true);
    setError("");
    if (kind === "retry") request.current ??= crypto.randomUUID();
    try {
      await auth.request(root + "/generations/" + build.id + "/" + kind, {
        method: "POST",
        body: kind === "retry" ? { clientRequestId: request.current } : {},
      });
      request.current = null;
      setRevision((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {(build ?? selectedBuild)?.job.chapterCoverage ? (
        <ChapterCoverage build={(build ?? selectedBuild)!} />
      ) : null}
      {!job && error ? (
        <div className="cloud-error" role="alert">
          <p>{error}</p>
          <button className="btn" onClick={() => setRevision((v) => v + 1)}>
            重新读取生成任务
          </button>
        </div>
      ) : null}
      {!job && unfinished ? (
        <div className="cloud-archive-note">
          <p>有一项学习计划尚未完成保存。</p>
          <button
            className="btn"
            onClick={() => onNavigate(base + "?slimJob=" + unfinished.id)}
          >
            查看生成任务
          </button>
        </div>
      ) : null}
      {job ? (
        <div className="study-plans-page">
          <header className="study-plans-heading">
            <span className="study-plans-mark">
              <Route size={25} />
            </span>
            <h1>学习计划</h1>
            <button className="btn" onClick={() => onNavigate(base)}>
              全部计划
            </button>
          </header>
          {error ? (
            <div className="cloud-error" role="alert">
              <p>{error}</p>
              <button className="btn" onClick={() => setRevision((v) => v + 1)}>
                <RefreshCw size={14} />
                重新读取
              </button>
            </div>
          ) : null}
          {!build ||
          ["queued", "running", "succeeded"].includes(build.job.status) ? (
            <div className="cloud-empty">
              <LoaderCircle className="study-auth-spinner" size={28} />
              <h2>
                {build?.job.status === "succeeded"
                  ? "正在保存学习计划"
                  : "正在把资料整理成学习计划"}
              </h2>
              <p>完成后会保存每天的学习目标、资料和任务。</p>
              {build && ["queued", "running"].includes(build.job.status) ? (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void action("cancel")}
                >
                  停止生成
                </button>
              ) : null}
            </div>
          ) : (
            <div className="cloud-empty">
              <h2>
                {build.job.status === "cancelled"
                  ? "已停止生成"
                  : "这次计划未能完成"}
              </h2>
              <p>{jobError(build.job.errorCode)}</p>
              {build.job.attemptCount < 3 ? (
                <button
                  className="btn btn-black"
                  disabled={busy}
                  onClick={() => void action("retry")}
                >
                  按原设置重试
                </button>
              ) : null}
              <button
                className="btn"
                disabled={busy}
                onClick={() => setGenerate(true)}
              >
                重新选择资料
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {selectedBuild?.personalization ? (
            <details className="cloud-archive-note">
              <summary>生成依据</summary>
              <p>
                {selectedBuild.personalization.enabled &&
                selectedBuild.personalization.profileVersion
                  ? `使用已确认学习档案 v${selectedBuild.personalization.profileVersion}`
                  : "未使用学习档案"}{" "}
                · 每天 {selectedBuild.dailyMinutes} 分钟（
                {
                  {
                    request: "本次设置",
                    profile: "学习档案",
                    product: "默认设置",
                  }[selectedBuild.personalization.origins.dailyMinutes]
                }
                ） · {selectedBuild.days} 天
              </p>
              <p>
                生成时的档案与资料版本已固定，后续修改不会改写这份计划或完成记录。
              </p>
            </details>
          ) : null}
          <PlansPanel
            studySetId={studySetId}
            onNavigate={onNavigate}
            slim
            taskOrder={
              savedBuilds.find(
                (b) =>
                  b.planId ===
                  new URLSearchParams(path.split("?")[1]).get("planId"),
              )?.taskIds
            }
            onGenerate={() => setGenerate(true)}
          />
        </>
      )}
      {generate ? (
        <GenerateDialog
          key={root}
          materials={materials}
          root={root}
          onClose={() => setGenerate(false)}
          onCreated={(b) => {
            setGenerate(false);
            onNavigate(base + "?slimJob=" + b.id);
          }}
        />
      ) : null}
    </>
  );
}

function ChapterCoverage({ build }: { build: Build }) {
  const c = build.job.chapterCoverage;
  if (!c) return null;
  return (
    <details className="cloud-archive-note">
      <summary>
        资料覆盖 · 已整理 {c.processedChapters}/{c.totalChapters} 章节片段 ·
        计划引用 {c.coveredChapters}/{c.totalChapters}
      </summary>
      <p>
        概要只依据选取的原文片段，其余内容未纳入。已整理不代表全文已读，也不代表全部内容已安排进计划。
      </p>
      <ul>
        {c.chapters.map((x) => (
          <li key={x.key}>
            {x.materialTitle} · {x.title}：
            {{
              succeeded: "概要完成",
              cached: "复用已验证概要",
              running: ["queued", "running"].includes(build.job.status)
                ? "整理中"
                : "整理中断",
              failed: "概要失败",
              cancelled: "已停止",
              pending: ["queued", "running"].includes(build.job.status)
                ? "等待整理"
                : "尚未完成",
              not_selected: "未处理",
            }[x.status] ?? "未处理"}
            {x.covered ? "；计划已引用" : ""}
            {x.selected
              ? `（选取原文 ${Math.min(x.usedCharacters, x.originalCharacters)}/${x.originalCharacters} 字符）`
              : ""}
          </li>
        ))}
      </ul>
      {c.unlistedChapters ? (
        <p>另有 {c.unlistedChapters} 章节未列入本次处理范围。</p>
      ) : null}
    </details>
  );
}
