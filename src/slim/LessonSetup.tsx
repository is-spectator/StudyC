import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import { captureStorageSession } from "../lib/account-storage";
import { createLessonApi } from "./lesson-api";
import { clearAdaptiveStart, readAdaptiveStart, readLessonSetupContext, saveAdaptiveStart, type AdaptiveStartInput } from "./preparation-local";
import { adultAvailabilityLabels, type AdultAvailability, type ChildLessonChoice } from "./preparation-settings";
import { lessonPath } from "./lesson-route";
import { reviewedCoursePath } from "./reviewed-course-route";

export default function LessonSetup({ studySetId, courseId, onNavigate }: { studySetId: string; courseId: string; onNavigate: (path: string) => boolean }) {
  const { request } = useAuth(), api = useMemo(() => createLessonApi(request, studySetId), [request, studySetId]);
  const [context] = useState(() => readLessonSetupContext(studySetId, courseId));
  const [pending, setPending] = useState(() => readAdaptiveStart(studySetId, courseId));
  const [presentation, setPresentation] = useState<ChildLessonChoice["presentationPreference"]>(pending?.childChoice?.presentationPreference);
  const [expression, setExpression] = useState<ChildLessonChoice["expressionPreference"]>(pending?.childChoice?.expressionPreference);
  const [adult, setAdult] = useState<AdultAvailability | "">(pending?.adultAvailability ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const scope = useRef<AbortController | null>(null), lock = useRef(false), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { const c = new AbortController(); scope.current = c; heading.current?.focus(); return () => c.abort(); }, [api]);
  async function start() {
    if (lock.current || (!pending && !adult)) return;
    const input: AdaptiveStartInput = pending ?? { clientRequestId: crypto.randomUUID(), expectedCourseVersion: 1, adultAvailability: adult as AdultAvailability,
      ...(presentation || expression ? { childChoice: { ...(presentation ? { presentationPreference: presentation } : {}), ...(expression ? { expressionPreference: expression } : {}) } } : {}) };
    if (!saveAdaptiveStart(studySetId, courseId, input)) {
      const other = readAdaptiveStart(studySetId, courseId);
      if (other) { setPending(other); setPresentation(other.childChoice?.presentationPreference); setExpression(other.childChoice?.expressionPreference); setAdult(other.adultAvailability ?? ""); setError("另一个窗口留有未确认的开课请求。先按原请求核对，选择不会被改写。"); }
      else setError("本机暂时无法保留开课请求，尚未发送。请先返回家长预览，释放浏览器存储后再试。");
      return;
    }
    lock.current = true; setBusy(true); setError(""); setNotice(""); setPending(input);
    const signal = scope.current?.signal, stillAccount = captureStorageSession();
    try {
      const result = await api.start(courseId, input, signal); if (signal?.aborted || !stillAccount()) return;
      clearAdaptiveStart(studySetId, courseId, input); setPending(null); onNavigate(lessonPath(studySetId, result.session.id));
    } catch (cause) {
      if (signal?.aborted || !stillAccount()) return;
      setError(cause instanceof Error ? cause.message : "开课结果尚未确认，请按原请求重试。");
      if (cause instanceof AuthApiError && [400, 403, 404, 409, 422].includes(cause.status)) { clearAdaptiveStart(studySetId, courseId, input); setPending(null); setNotice("这次没有覆盖课堂记录。可以调整陪伴和选择后再开始，或交回家长核对。"); }
      else setNotice("原开课请求已保留。选择暂时锁住，按原请求重试，不会另开一份未完成的课堂。");
    } finally { lock.current = false; if (!signal?.aborted && stillAccount()) setBusy(false); }
  }
  const readBlocked = !pending && context?.adultRequired && adult !== "present";
  return <section className="lesson-classroom lesson-setup" aria-label="孩子开课前选择">
    <header className="lesson-header"><div><span className="cloud-field-hint">StudyC · 准备开始</span><h1 ref={heading} tabIndex={-1}>这一小课，你想怎样开始？</h1></div><button className="btn" disabled={busy} onClick={() => onNavigate(reviewedCoursePath(studySetId, courseId))}>交回家长查看课程</button></header>
    <p>这里不显示家长答案预览。选好后一次看一个任务，随时可以暂停保存。</p>
    {context ? <p className="cloud-field-hint">最初备课的安排：{context.childChoice.presentationPreference === "show_first" ? "先看示范" : "先自己试"}，{context.childChoice.expressionPreference === "written" ? "先用文字记录" : "先用指图记录"}。默认沿用安排；只有明确点选的新选择才记为你这次的选择。若这节课已经开始，会直接继续原来的方式和进度。</p> : null}
    {!context ? <p className="reviewed-course-note">还没有恢复这节课的陪读与讲法安排，请大人先确认今天的实际情况。不确定是否需要陪读时，可以交回家长核对课程；有陪读需要就等能陪完的大人一起开始。</p> : null}
    <fieldset disabled={busy || !!pending} className="lesson-task">
      <legend>先选一种开始方式</legend><div className="lesson-setup-options" role="group" aria-label="怎样开始本节课"><button className="btn" aria-pressed={presentation === "try_first"} onClick={() => setPresentation("try_first")}>我想先自己试</button><button className="btn" aria-pressed={presentation === "show_first"} onClick={() => setPresentation("show_first")}>我想先看个示范</button><button className="btn" aria-pressed={presentation === undefined} onClick={() => setPresentation(undefined)}>按备好的安排</button></div>
      <h2>怎样留下自己的想法？</h2><div className="lesson-setup-options" role="group" aria-label="怎样记录本节课"><button className="btn" aria-pressed={expression === "point"} onClick={() => setExpression("point")}>先用指图记录</button><button className="btn" aria-pressed={expression === "written"} onClick={() => setExpression("written")}>先用文字记录</button><button className="btn" aria-pressed={expression === undefined} onClick={() => setExpression(undefined)}>沿用这节课设置</button></div>
      <p className="cloud-field-hint">可以换成今天想用的办法。已经开始的课堂会继续原有进度，不回改已经留下的记录。</p>
      <label>请大人确认：现在能陪到哪里？<select name="lessonSetupAdult" value={adult} onChange={(event) => setAdult(event.target.value as AdultAvailability | "")}><option value="">确认今天的实际陪伴情况</option>{Object.entries(adultAvailabilityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {context?.adultRequired ? <p className="reviewed-course-note">这节课需要有人全程逐字读题或忠实代记。现在没人能陪完时，可以先保留备课，稍后再来；当前版本不会自动朗读。</p> : <p className="cloud-field-hint">如果读题吃力，请先等能陪读的大人一起开始。只读题和讲解数学方法会分别记录。</p>}
    </fieldset>
    {error ? <div role="alert" className="cloud-error">{error}</div> : null}{notice ? <p role="status" className="lesson-notice">{notice}</p> : null}
    <button className="btn btn-black" disabled={busy || (!pending && (!adult || !!readBlocked))} onClick={() => void start()}>{busy ? "正在打开这一小课…" : pending ? "按原请求继续打开课堂" : "开始今天这节课"}</button>
    {readBlocked ? <p className="cloud-field-hint">今天先备课，能全程陪读时再开始。</p> : null}
  </section>;
}
