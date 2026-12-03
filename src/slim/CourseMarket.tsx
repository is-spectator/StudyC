import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Clock3, Play, RefreshCw } from "lucide-react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { AuthApiError } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { createCourseMarketApi, type ClassroomStart, type ClassroomSummary, type MarketCourse, type MarketCourseDetail } from "./course-market-api.ts";
import { clearMarketStart, readMarketStart, saveMarketStart } from "./course-market-local.ts";
import { CourseObject } from "./course-market-visual.tsx";
import "./course-market.css";

export interface CourseMarketProps { courseId?: string; view?: "market" | "mine"; onNavigate: (path: string) => boolean }
const message = (e: unknown) => e instanceof Error ? e.message : "课程暂时没有读到，请重试。";
const examples = { animals: ["rabbit", "bear"], fruits: ["apple", "pear"], counters: ["counter", "counter"], shapes: ["cube", "sphere", "cylinder"] } as const;
export function MarketCover({ kind }: { kind: MarketCourse["coverKind"] }) { return <div className={`cm-cover cm-cover-${kind}`} aria-hidden="true">{examples[kind].map((objectKind, index) => <CourseObject key={index} object={{ id: `cover-${index}`, kind: objectKind, label: "", color: index % 2 ? "orange" : "blue", size: "large" }} />)}</div>; }
export default function CourseMarket(props: CourseMarketProps) { const { user } = useAuth(); return <CourseMarketContent key={`${user?.id}:${props.view}:${props.courseId}`} {...props} />; }
function CourseMarketContent({ courseId, view = "market", onNavigate }: CourseMarketProps) {
  const { request, user } = useAuth();
  const api = useMemo(() => createCourseMarketApi(request), [request]);
  const [courses, setCourses] = useState<MarketCourse[]>([]), [detail, setDetail] = useState<MarketCourseDetail | null>(null), [sessions, setSessions] = useState<ClassroomSummary[]>([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState(""), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0);
  const [preference, setPreference] = useState<"" | "show_first" | "try_first">(""), [pending, setPending] = useState<ClassroomStart | null>(null);
  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession(); setLoading(true); setError(""); setDetail(null); setPreference(""); setPending(courseId ? readMarketStart(courseId) : null);
    Promise.all([courseId ? api.detail(courseId, controller.signal) : view === "mine" ? Promise.resolve([]) : api.list(controller.signal), api.sessions(controller.signal)]).then(([data, items]) => {
      if (!current() || controller.signal.aborted) return;
      if (Array.isArray(data)) setCourses(data); else setDetail(data); setSessions(items);
    }).catch(e => { if (!controller.signal.aborted && current()) setError(message(e)); }).finally(() => { if (!controller.signal.aborted && current()) setLoading(false); });
    return () => controller.abort();
  }, [api, courseId, retry, user?.id, view]);
  useEffect(() => { return () => active.current?.abort(); }, []);
  const active = useMemo(() => ({ current: null as AbortController | null }), []);
  async function start() {
    if (!detail || busy) return; const current = captureStorageSession();
    const input: ClassroomStart = pending ?? { clientRequestId: crypto.randomUUID(), courseId: detail.id, ...(preference ? { presentationPreference: preference } : {}) };
    if (!saveMarketStart(input)) { setError("浏览器未能保留这次开课请求。请允许此网站保存数据后再试；暂未发送请求。"); return; }
    setPending(input); setBusy(true); setError(""); const controller = new AbortController(); active.current = controller;
    try { const result = await api.start(input, controller.signal); if (!current() || controller.signal.aborted) return; clearMarketStart(input); setPending(null); onNavigate(`/platform/classroom/${result.session.id}`); }
    catch (e) { if (!controller.signal.aborted && current()) { if (e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408) { clearMarketStart(input); setPending(null); } setError(message(e)); } }
    finally { if (!controller.signal.aborted && current()) setBusy(false); }
  }
  const open = detail ? sessions.find(s => s.courseId === detail.id && s.status !== "completed") : null;
  return <section className="cm-market" aria-label="课程市场与我的课程">
    <header className="cm-page-header"><div><span className="cm-eyebrow">StudyC · {view === "mine" ? "我的课程" : "课程市场"}</span><h1>{detail?.title ?? (courseId ? "课程详情" : view === "mine" ? "继续孩子的学习" : "挑一节，直接开始")}</h1><p>{detail?.subtitle ?? (view === "mine" ? "从保存的位置接着学，也可以查看已经结束的课堂简报。" : "从一节短课开始，边学边看孩子怎样理解。")}</p></div>{courseId || view === "mine" ? <button className="btn" onClick={() => onNavigate("/platform/market")}><ArrowLeft size={16} />{view === "mine" ? "挑一节新课" : "返回市场"}</button> : <BookOpen size={28} />}</header>
    {error ? <div className="cm-alert" role="alert"><p>{error}</p>{!pending ? <button className="btn" onClick={() => setRetry(v => v + 1)}><RefreshCw size={15} />重新读取</button> : null}</div> : null}
    {loading ? <p className="cm-muted" role="status">正在读取课程…</p> : detail ? <div className="cm-detail">
      <section><MarketCover kind={detail.coverKind} /><div className="cm-detail-meta"><span>{detail.maturityLabel}</span><span><Clock3 size={15} />约 {detail.estimatedMinutes} 分钟 · 可暂停</span><span>{detail.level}</span></div><h2>这节课，孩子将练习</h2><ul>{detail.objectives.map(t => <li key={t}>{t}</li>)}</ul><h2>一小步一小步来</h2><ol className="cm-preview-steps">{detail.stepPreviews.map(s => <li key={s.id}>{s.title}</li>)}</ol><details><summary>适合什么起点？</summary><ul>{detail.prerequisites.map(t => <li key={t}>{t}</li>)}</ul><p>{detail.selfLearningBoundary}</p></details></section>
      <aside className="cm-start-card"><span className="cm-eyebrow">给孩子一节完整的短课</span><h2>{open ? "接着上次学" : "准备好就开始"}</h2><p>不用备课。进入后会有图、操作和当前这一步的标准讲解。不会时可以放慢，也可以休息。</p>{open ? <p className="cm-muted">已有一节{open.status === "paused" ? "暂停的" : "进行中的"}课堂，将保留原来的学习方式和位置。</p> : <div className="cm-start-preference"><label htmlFor="cm-start-preference">孩子现在想怎么开始？</label><select id="cm-start-preference" value={preference} disabled={busy || !!pending} onChange={e => setPreference(e.target.value as typeof preference)}><option value="">按默认安排</option><option value="show_first">先看一个例子</option><option value="try_first">我想先试一试</option></select></div>}
        {pending ? <p className="cm-pending" role="status">上次开课请求还在核对。重试会沿用同一次请求，不重复建课。</p> : null}<button className="btn btn-black cm-primary" disabled={busy} onClick={() => void start()}><Play size={17} />{busy ? "正在进入…" : pending ? "核对并继续这次开课" : open ? "继续这节课" : "给孩子开始"}</button><small>样板试用 · 当前为审核课程内容，不是即时生成的自由教学。</small></aside>
    </div> : !courseId ? <>{view === "market" ? <div className="cm-course-grid">{courses.map(course => <article className="cm-course-card" key={course.id}><MarketCover kind={course.coverKind} /><div><span className="cm-eyebrow">{course.maturityLabel}</span><h2>{course.title}</h2><p>{course.subtitle}</p><div className="cm-card-tags"><span>{course.level}</span><span>约 {course.estimatedMinutes} 分钟</span></div><button className="btn" onClick={() => onNavigate(`/platform/market/${course.id}`)}>看看这节课<ArrowRight size={16} /></button></div></article>)}</div> : null}{sessions.length ? <section className="cm-recent"><h2>我的学习记录</h2>{sessions.map(s => <button key={s.id} className="cm-session-link" onClick={() => onNavigate(`/platform/classroom/${s.id}`)}><span><strong>{s.title}</strong><small>{s.status === "completed" ? "已结束 · 查看简报" : s.status === "paused" ? "已暂停 · 继续学习" : "进行中 · 继续学习"}</small></span><ArrowRight size={17} /></button>)}</section> : view === "mine" ? <section className="cm-recent"><p className="cm-muted">还没有开始的课程。去市场挑一节，开始后会在这里保留位置。</p></section> : null}</> : null}
  </section>;
}
