import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Clock3, Play, RefreshCw, Search, X } from "lucide-react";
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
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState("");
  const [subject, setSubject] = useState("");
  const [grade, setGrade] = useState("");
  const [semester, setSemester] = useState("");
  const hasFilters = !!(stage || subject || grade || semester);
  function clearFilters() { setSearch(""); setStage(""); setSubject(""); setGrade(""); setSemester(""); }
  const isCatalog = !courseId && view === "market";
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const filteredCourses = courses.filter(({ course }) => {
    const text = [course.title, course.subtitle, course.level, ...course.topics].join(" ").toLocaleLowerCase();
    return terms.every(term => text.includes(term))
      && (!stage || stage === "小学")
      && (!subject || course.subject === subject)
      && (!grade || course.level.includes(grade))
      && (!semester || course.level.includes(semester));
  });
  const detail = entry?.course, reviewed = entry?.runtime === "reviewed_market" ? entry.course : null;
  const [loading, setLoading] = useState(true), [error, setError] = useState(""), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0);
  const [preference, setPreference] = useState<"" | "show_first" | "try_first">(""), [pending, setPending] = useState<CatalogStart | null>(null);
  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession(); setLoading(true); setError(""); setEntry(null); setPreference(""); setPending(courseId ? readCatalogStart(courseId) : null);
    Promise.all([courseId ? api.detail(courseId, controller.signal) : view === "mine" ? Promise.resolve([]) : api.list(controller.signal), courseId || view === "mine" ? api.sessions(controller.signal) : Promise.resolve([])]).then(([data, items]) => {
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
    if (!saveCatalogStart(input)) { setError("暂时无法保存开课信息，请允许浏览器保存网站数据后重试。课程尚未开始。"); return; }
    setPending(input); setBusy(true); setError(""); const controller = new AbortController(); active.current = controller;
    try { const result = await api.start(input, controller.signal); if (!current() || controller.signal.aborted) return; clearCatalogStart(input); setPending(null); onNavigate(`/platform/classroom/${result.session.id}`); }
    catch (e) { if (!controller.signal.aborted && current()) { if (e instanceof AuthApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.code !== "account_mismatch") { clearCatalogStart(input); setPending(null); } setError(message(e)); } }
    finally { active.current = null; if (!controller.signal.aborted && current()) setBusy(false); }
  }
  const open = entry ? sessions.find(s => s.runtime === entry.runtime && s.courseId === entry.course.id && s.status !== "completed") : null;
  return <section className={`cm-market${isCatalog ? " cm-market-catalog" : ""}`} aria-label={view === "mine" ? "我的课程" : "课程市场"}>
    <header className="cm-page-header"><div>{!isCatalog && <span className="cm-eyebrow">{view === "mine" ? "我的课程" : "课程详情"}</span>}<h1>{detail?.title ?? (courseId ? "课程详情" : view === "mine" ? "继续孩子的学习" : "课程市场")}</h1><p>{detail?.subtitle ?? (view === "mine" ? "从保存的位置接着学，也可以查看已经结束的课堂简报。" : "挑一节感兴趣的课，开始孩子的探索。")}</p></div>{courseId || view === "mine" ? <button className="btn" onClick={() => onNavigate("/platform/market")}><ArrowLeft size={16} />{view === "mine" ? "挑一节新课" : "返回市场"}</button> : null}</header>
    {isCatalog && <div className="cm-catalog-toolbar" role="search" aria-label="搜索课程">
      <div className="cm-course-search">
        <Search size={18} aria-hidden="true" />
        <input id="cm-course-search" type="search" aria-label="搜索课程名称、知识点或年级" placeholder="搜索课程名称、知识点或年级" value={search} onChange={e => setSearch(e.target.value)} />
        {search && <button type="button" aria-label="清空搜索" onClick={() => { setSearch(""); document.getElementById("cm-course-search")?.focus(); }}><X size={16} aria-hidden="true" /></button>}
      </div>
      {!loading && !error && <span className="cm-search-count" role="status">{terms.length || hasFilters ? `找到 ${filteredCourses.length} 节课程` : `${courses.length} 节课程`}</span>}
    </div>}
    {isCatalog && <div className="cm-catalog-filters" role="group" aria-label="课程分类筛选">
      <label>学段<select aria-label="学段" value={stage} onChange={e => setStage(e.target.value)}><option value="">全部学段</option><option value="小学">小学</option></select></label>
      <label>学科<select aria-label="学科" value={subject} onChange={e => setSubject(e.target.value)}><option value="">全部学科</option><option value="math">数学</option></select></label>
      <label>年级<select aria-label="年级" value={grade} onChange={e => setGrade(e.target.value)}><option value="">全部年级</option>{["一年级", "二年级", "三年级", "四年级", "五年级", "六年级"].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>学期<select aria-label="学期" value={semester} onChange={e => setSemester(e.target.value)}><option value="">全部学期</option><option value="上册">上册</option><option value="下册">下册</option></select></label>
      {(hasFilters || terms.length > 0) && <button className="cm-filter-reset" onClick={clearFilters}><X size={14} aria-hidden="true" />重置筛选</button>}
    </div>}
    {error ? <div className="cm-alert" role="alert"><p>{error}</p><button className="btn" disabled={busy} onClick={() => setRetry(v => v + 1)}><RefreshCw size={15} />重新读取</button></div> : null}
    {loading ? <p className="cm-muted" role="status">正在读取课程…</p> : detail ? <div className="cm-detail">
      <section><MarketCover kind={detail.coverKind} /><div className="cm-detail-meta"><span><Clock3 size={15} />约 {detail.estimatedMinutes} 分钟 · 可暂停</span><span>{detail.level}</span></div><h2>这节课，孩子将练习</h2><ul>{detail.objectives.map(t => <li key={t}>{t}</li>)}</ul><h2>一小步一小步来</h2><ol className="cm-preview-steps">{entry?.runtime === "legacy" ? entry.course.stepPreviews.map(s => <li key={s.id}>{s.title}</li>) : (detail.coverKind === "fraction_bottles" ? ["先认清总量和每瓶容量", "用分装图理解总量里有几个每份量", "选择算式并作答，向 AI 老师寻求分步帮助", "换成丝带分段，再查看本次学习记录"] : ["先试一题，看看孩子怎样理解整体与部分", "用面积图讲清分数之间的关系", "亲手作答，遇到困难时向 AI 老师提问", "尝试新的情境，再查看本次学习记录"]).map(t => <li key={t}>{t}</li>)}</ol>
        {reviewed ? <section className="cm-adaptive-note"><h2>跟着孩子的理解调整</h2><p>课堂结合学员卡和真实作答安排讲解。孩子可以向右侧 AI 老师说“简单一点”“难一点”或换一个喜欢的情境，新的练习会出现在左侧课堂里。</p><p className="cm-muted">原来的答案会保留，随时可以回到原题继续。做完一节课，不会直接等同于完全掌握。</p></section> : null}
        <details><summary>适合什么起点？</summary><ul>{detail.prerequisites.map(t => <li key={t}>{t}</li>)}</ul><p>{detail.selfLearningBoundary}</p>{reviewed ? <p className="cm-muted">知识范围参考：{reviewed.sourceLabel}。</p> : null}</details></section>
      <aside className="cm-start-card"><span className="cm-eyebrow">给孩子一节完整的短课</span><h2>{open ? "接着上次学" : "准备好就开始"}</h2><p>{reviewed ? "应用后，课程会保存到“我的课程”。孩子可以直接进入图文课堂，在右侧向 AI 老师提问，家长不用另行备课。" : "不用备课。进入后会有图、操作和当前这一步的标准讲解。不会时可以放慢，也可以休息。"}</p>{open ? <p className="cm-muted">已有一节{open.status === "paused" ? "暂停的" : "进行中的"}课堂，将保留原来的学习方式和位置。</p> : !reviewed ? <div className="cm-start-preference"><label htmlFor="cm-start-preference">孩子现在想怎么开始？</label><select id="cm-start-preference" value={preference} disabled={busy || !!pending} onChange={e => setPreference(e.target.value as typeof preference)}><option value="">按默认安排</option><option value="show_first">先看一个例子</option><option value="try_first">我想先试一试</option></select></div> : null}
        {reviewed?.availability === "unavailable" ? <div className="cm-pending" role="status">{reviewed.unavailableReason}
          <button className="btn" disabled={busy} onClick={() => setRetry(n => n + 1)}>重新检查课堂</button>
        </div> : null}
        {pending ? <p className="cm-pending" role="status">正在确认上次是否已成功开课，重试不会重复创建课程。</p> : null}<button className="btn btn-black cm-primary" disabled={busy || reviewed?.availability === "unavailable" && !open && !pending} onClick={() => void start()}><Play size={17} />{busy ? "正在进入…" : pending ? "继续开课" : open ? reviewed?.availability === "unavailable" ? "查看已存课堂" : "继续学习" : reviewed?.availability === "unavailable" ? "暂不可开始" : reviewed ? "应用课程" : "给孩子开始"}</button>
        <small>进度自动保存，随时回来继续。</small></aside>
    </div> : !courseId ? <>{view === "market" ? <div className="cm-course-grid">{filteredCourses.map(({ course }) => <article className="cm-course-card" key={course.id}><MarketCover kind={course.coverKind} /><div><h2>{course.title}</h2><p>{course.subtitle}</p><div className="cm-card-tags"><span>{course.level}</span><span>约 {course.estimatedMinutes} 分钟</span></div><button className="btn" onClick={() => onNavigate(`/platform/market/${course.id}`)}>看看这节课<ArrowRight size={16} /></button></div></article>)}</div> : null}
      {isCatalog && !error && filteredCourses.length === 0 && <div className="cm-search-empty">
        <Search size={24} aria-hidden="true" /><h2>{terms.length || hasFilters ? "没有找到相关课程" : "新课程正在路上"}</h2>
        <p>{terms.length || hasFilters ? "换个关键词，或调整学段、学科和年级试试。" : "过些时候再来看看吧。"}</p>
        {(terms.length > 0 || hasFilters) && <button className="btn" onClick={clearFilters}>查看全部课程<ArrowRight size={16} /></button>}
      </div>}{view === "mine" && sessions.length ? <section className="cm-recent"><h2>我的学习记录</h2>{sessions.map(s => <button key={s.id} className="cm-session-link" onClick={() => onNavigate(`/platform/classroom/${s.id}`)}><span><strong>{s.title}</strong><small>{s.status === "completed" ? "已结束 · 查看学习记录" : s.status === "paused" ? "已暂停 · 继续学习" : "进行中 · 继续学习"}</small></span><ArrowRight size={17} /></button>)}</section> : view === "mine" ? <section className="cm-recent"><p className="cm-muted">还没有开始的课程。去市场挑一节，开始后会在这里保留位置。</p></section> : null}</> : null}
  </section>;
}
