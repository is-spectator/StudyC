import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Clock3, Play, RefreshCw } from "lucide-react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { AuthApiError } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { createCourseCatalogApi, type CatalogStart, type CatalogSession, type CatalogCourse, type CatalogDetail } from "./course-catalog-api.ts";
import { clearCatalogStart, readCatalogStart, saveCatalogStart } from "./course-catalog-local.ts";
import { CourseObject } from "./course-market-visual.tsx";
import "./course-market.css";

export interface CourseMarketProps { courseId?: string; view?: "market" | "mine"; onNavigate: (path: string) => boolean }
const message = (e: unknown) => e instanceof Error ? e.message : "课程暂时没有读到，请重试。";
const examples = { animals: ["rabbit", "bear"], fruits: ["apple", "pear"], counters: ["counter", "counter"], shapes: ["cube", "sphere", "cylinder"] } as const;
export function MarketCover({ kind }: { kind: CatalogCourse["course"]["coverKind"] }) {
  if (kind === "fraction_bottles") return <div className="cm-cover cm-cover-fraction_bottles" aria-hidden="true"><svg viewBox="0 0 280 170" focusable="false">
    <path d="M51 29h85l-8 115H61z" fill="#fffefa" stroke="#716d66" strokeWidth="2" strokeLinejoin="round"/>
    <path d="M58 73h74l-5 64H63z" fill="#e5bd80"/>
    <path d="M137 46h15q22 0 19 24t-36 25" fill="none" stroke="#716d66" strokeWidth="5"/>
    <path d="M75 48h30m-30 20h21m-21 20h30m-30 20h21" stroke="#716d66" strokeWidth="2"/>
    <path d="M165 120h24m-8-7 8 7-8 7" fill="none" stroke="#716d66" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M219 65h17v19l9 12v47h-35V96l9-12z" fill="#fffefa" stroke="#716d66" strokeWidth="2" strokeLinejoin="round"/>
    <rect x="217" y="58" width="21" height="8" rx="3" fill="#879777"/>
    <path d="M215 116h25v22h-25z" fill="#bbeef0"/>
  </svg><span>总量里，有几个每份量</span></div>;
  if (kind === "fraction_area") return <div className="cm-cover cm-cover-fraction_area" aria-hidden="true"><svg viewBox="0 0 280 170" focusable="false">
    <rect x="31" y="21" width="218" height="128" rx="13" fill="#fffdf7" stroke="#72845a" strokeWidth="2" />
    {Array.from({ length: 12 }, (_, n) => <rect key={n} x={39 + n % 4 * 51} y={29 + Math.floor(n / 4) * 37} width="47" height="33" rx="5" fill={n % 4 === 3 ? "#f1eee3" : n < 3 ? "#718259" : "#cbd7b5"} />)}
    <path d="M46 139h146" fill="none" stroke="#a0ac8b" strokeWidth="2" strokeLinecap="round" />
  </svg><span>从整体，找到部分</span></div>;
  return <div className={`cm-cover cm-cover-${kind}`} aria-hidden="true">{examples[kind].map((objectKind, index) => <CourseObject key={index} object={{ id: `cover-${index}`, kind: objectKind, label: "", color: index % 2 ? "orange" : "blue", size: "large" }} />)}</div>;
}
export default function CourseMarket(props: CourseMarketProps) { const { user } = useAuth(); return <CourseMarketContent key={`${user?.id}:${props.view}:${props.courseId}`} {...props} />; }
function CourseMarketContent({ courseId, view = "market", onNavigate }: CourseMarketProps) {
  const { request, user } = useAuth();
  const api = useMemo(() => createCourseCatalogApi(request), [request]);
  const [courses, setCourses] = useState<CatalogCourse[]>([]), [entry, setEntry] = useState<CatalogDetail | null>(null), [sessions, setSessions] = useState<CatalogSession[]>([]);
  const detail = entry?.course, reviewed = entry?.runtime === "reviewed_market" ? entry.course : null;
  const [loading, setLoading] = useState(true), [error, setError] = useState(""), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0);
  const [preference, setPreference] = useState<"" | "show_first" | "try_first">(""), [pending, setPending] = useState<CatalogStart | null>(null);
  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession(); setLoading(true); setError(""); setEntry(null); setPreference(""); setPending(courseId ? readCatalogStart(courseId) : null);
    Promise.all([courseId ? api.detail(courseId, controller.signal) : view === "mine" ? Promise.resolve([]) : api.list(controller.signal), api.sessions(controller.signal)]).then(([data, items]) => {
      if (!current() || controller.signal.aborted) return;
      if (Array.isArray(data)) setCourses(data); else setEntry(data); setSessions(items);
    }).catch(e => { if (!controller.signal.aborted && current()) setError(message(e)); }).finally(() => { if (!controller.signal.aborted && current()) setLoading(false); });
    return () => controller.abort();
  }, [api, courseId, retry, user?.id, view]);
  useEffect(() => { return () => active.current?.abort(); }, []);
  const active = useMemo(() => ({ current: null as AbortController | null }), []);
  async function start() {
    if (!entry || busy || active.current || reviewed?.availability === "unavailable" && !open && !pending) return;
    if (open && !pending) { onNavigate(`/platform/classroom/${open.id}`); return; }
    const current = captureStorageSession();
    const input: CatalogStart = pending ?? (entry.runtime === "reviewed_market"
      ? { runtime: "reviewed_market", input: { clientRequestId: crypto.randomUUID(), source: entry.course.source } }
      : { runtime: "legacy", input: { clientRequestId: crypto.randomUUID(), courseId: entry.course.id, ...(preference ? { presentationPreference: preference } : {}) } });
    if (!saveCatalogStart(input)) { setError("浏览器未能保留这次开课请求。请允许此网站保存数据后再试；暂未发送请求。"); return; }
    setPending(input); setBusy(true); setError(""); const controller = new AbortController(); active.current = controller;
    try { const result = await api.start(input, controller.signal); if (!current() || controller.signal.aborted) return; clearCatalogStart(input); setPending(null); onNavigate(`/platform/classroom/${result.session.id}`); }
    catch (e) { if (!controller.signal.aborted && current()) { if (e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.code !== "account_mismatch") { clearCatalogStart(input); setPending(null); } setError(message(e)); } }
    finally { active.current = null; if (!controller.signal.aborted && current()) setBusy(false); }
  }
  const open = entry ? sessions.find(s => s.runtime === entry.runtime && s.courseId === entry.course.id && s.status !== "completed") : null;
  const completed = entry ? sessions.find(s => s.runtime === entry.runtime && s.courseId === entry.course.id && s.status === "completed") : null;
  return <section className="cm-market" aria-label="课程市场与我的课程">
    <header className="cm-page-header"><div><span className="cm-eyebrow">StudyC · {view === "mine" ? "我的课程" : "课程市场"}</span><h1>{detail?.title ?? (courseId ? "课程详情" : view === "mine" ? "继续孩子的学习" : "挑一节，直接开始")}</h1><p>{detail?.subtitle ?? (view === "mine" ? "从保存的位置接着学，也可以查看已经结束的课堂简报。" : "从一节短课开始，边学边看孩子怎样理解。")}</p></div>{courseId || view === "mine" ? <button className="btn" onClick={() => onNavigate("/platform/market")}><ArrowLeft size={16} />{view === "mine" ? "挑一节新课" : "返回市场"}</button> : <BookOpen size={28} />}</header>
    {error ? <div className="cm-alert" role="alert"><p>{error}</p><button className="btn" disabled={busy} onClick={() => setRetry(v => v + 1)}><RefreshCw size={15} />重新读取</button></div> : null}
    {loading ? <p className="cm-muted" role="status">正在读取课程…</p> : detail ? <div className="cm-detail">
      <section><MarketCover kind={detail.coverKind} /><div className="cm-detail-meta"><span>{detail.maturityLabel}</span><span><Clock3 size={15} />约 {detail.estimatedMinutes} 分钟 · 可暂停</span><span>{detail.level}</span></div><h2>这节课，孩子将练习</h2><ul>{detail.objectives.map(t => <li key={t}>{t}</li>)}</ul><h2>一小步一小步来</h2><ol className="cm-preview-steps">{entry?.runtime === "legacy" ? entry.course.stepPreviews.map(s => <li key={s.id}>{s.title}</li>) : (detail.coverKind === "fraction_bottles" ? ["先认清总量和每瓶容量", "用分装图理解总量里有几个每份量", "选择算式并作答，向 AI 老师寻求分步帮助", "换成丝带分段，再查看本次学习记录"] : ["先试一题，看看孩子怎样理解整体与部分", "用面积图讲清分数之间的关系", "亲手作答，遇到困难时向 AI 老师提问", "尝试新的情境，再查看本次学习记录"]).map(t => <li key={t}>{t}</li>)}</ol>
        {reviewed ? <section className="cm-adaptive-note"><h2>跟着孩子的理解调整</h2><p>课堂结合学员卡和真实作答安排讲解。孩子可以向右侧 AI 老师说“简单一点”“难一点”或换一个喜欢的情境，新的练习会出现在左侧课堂里。</p><p className="cm-muted">原来的答案会保留，随时可以回到原题继续。做完一节课，不会直接等同于完全掌握。</p></section> : null}
        <details><summary>适合什么起点？</summary><ul>{detail.prerequisites.map(t => <li key={t}>{t}</li>)}</ul><p>{detail.selfLearningBoundary}</p>{reviewed ? <p className="cm-muted">知识范围参考：{reviewed.sourceLabel}。课堂内容为自编样课。</p> : null}</details></section>
      <aside className="cm-start-card"><span className="cm-eyebrow">给孩子一节完整的短课</span><h2>{open ? "接着上次学" : "准备好就开始"}</h2><p>{reviewed ? "应用后，课程会保存到“我的课程”。孩子可以直接进入图文课堂，在右侧向 AI 老师提问，家长不用另行备课。" : "不用备课。进入后会有图、操作和当前这一步的标准讲解。不会时可以放慢，也可以休息。"}</p>{open ? <p className="cm-muted">已有一节{open.status === "paused" ? "暂停的" : "进行中的"}课堂，将保留原来的学习方式和位置。</p> : !reviewed ? <div className="cm-start-preference"><label htmlFor="cm-start-preference">孩子现在想怎么开始？</label><select id="cm-start-preference" value={preference} disabled={busy || !!pending} onChange={e => setPreference(e.target.value as typeof preference)}><option value="">按默认安排</option><option value="show_first">先看一个例子</option><option value="try_first">我想先试一试</option></select></div> : null}
        {reviewed?.availability === "unavailable" ? <p className="cm-pending" role="status">{reviewed.unavailableReason}</p> : null}
        {pending ? <p className="cm-pending" role="status">上次开课请求还在核对。重试会沿用同一次请求，不重复建课。</p> : null}<button className="btn btn-black cm-primary" disabled={busy || reviewed?.availability === "unavailable" && !open && !pending} onClick={() => void start()}><Play size={17} />{busy ? "正在进入…" : pending ? "核对并继续这次开课" : open ? reviewed?.availability === "unavailable" ? "查看已存课堂" : "继续学习" : reviewed?.availability === "unavailable" ? "暂不可开始" : reviewed ? "应用课程" : "给孩子开始"}</button>
        {completed ? <button className="btn cm-primary" onClick={() => onNavigate(`/platform/classroom/${completed.id}`)}>查看上次学习记录</button> : null}
        <small>{reviewed ? "样课试用 · 每个账户使用一张学员卡，学习记录只属于这个孩子。" : "样板试用 · 当前为审核课程内容，不是即时生成的自由教学。"}</small></aside>
    </div> : !courseId ? <>{view === "market" ? <div className="cm-course-grid">{courses.map(({ course }) => <article className="cm-course-card" key={course.id}><MarketCover kind={course.coverKind} /><div><span className="cm-eyebrow">{course.maturityLabel}</span><h2>{course.title}</h2><p>{course.subtitle}</p><div className="cm-card-tags"><span>{course.level}</span><span>约 {course.estimatedMinutes} 分钟</span></div><button className="btn" onClick={() => onNavigate(`/platform/market/${course.id}`)}>看看这节课<ArrowRight size={16} /></button></div></article>)}</div> : null}{sessions.length ? <section className="cm-recent"><h2>我的学习记录</h2>{sessions.map(s => <button key={s.id} className="cm-session-link" onClick={() => onNavigate(`/platform/classroom/${s.id}`)}><span><strong>{s.title}</strong><small>{s.status === "completed" ? "已结束 · 查看学习记录" : s.status === "paused" ? "已暂停 · 继续学习" : "进行中 · 继续学习"}</small></span><ArrowRight size={17} /></button>)}</section> : view === "mine" ? <section className="cm-recent"><p className="cm-muted">还没有开始的课程。去市场挑一节，开始后会在这里保留位置。</p></section> : null}</> : null}
  </section>;
}
