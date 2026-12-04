import { useEffect, useMemo, useState, type MouseEvent } from "react";
import CourseEntry from '../../slim/CourseEntry';
import { ArrowRight, BookOpen, CalendarDays, ChevronDown, ClipboardCheck, Clock3, FileText, Layers, MessageCircle, Plus, RefreshCw, Route, Upload } from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import type { StudySet, MaterialSummary, StudyApi, TextMaterial } from "../api";
import { studySetPath, materialPath } from "../routes";
import { createLibraryApi, type LibrarySet } from "./api";
import SetActions, { studyDate } from "./SetActions";
import "./overview-trial.css";

type Materials = {
  items: MaterialSummary[];
  loading: boolean;
  loadingMore: boolean;
  error: string;
  nextCursor: string | null;
  reload: () => void;
  loadMore: () => Promise<void>;
};

export default function SetOverview({ set, api, materials, onNavigate, onRename, slim = false }: {
  set: StudySet;
  api: StudyApi;
  materials: Materials;
  onNavigate: (path: string) => boolean;
  onRename: (set: StudySet) => void;
  slim?: boolean;
}) {
  const auth = useAuth();
  const library = useMemo(() => createLibraryApi(auth.request), [auth.request]);
  const [detail, setDetail] = useState<LibrarySet | null>(null);
  const [detailError, setDetailError] = useState("");
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [previews, setPreviews] = useState<Record<string, TextMaterial>>({});
  const previewMaterials = useMemo(() => materials.items.slice(0, 3), [materials.items]);
  const root = studySetPath(set.id);
  const summary = detail?.id === set.id ? detail.summary : undefined;
  const firstMaterial = materials.items[0];

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setDetailError("");
    void library.get(set.id, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail(value);
    }).catch(error => {
      if (!controller.signal.aborted)
        setDetailError(error instanceof Error ? error.message : "学习进度暂时无法读取。");
    });
    return () => controller.abort();
  }, [library, set.id, revision]);

  useEffect(() => {
    const controller = new AbortController();
    setPreviews({});
    void Promise.allSettled(previewMaterials.map(material =>
      api.getMaterial(set.id, material.id, controller.signal),
    )).then(results => {
      if (controller.signal.aborted) return;
      const next: Record<string, TextMaterial> = {};
      for (const result of results)
        if (result.status === "fulfilled") next[result.value.id] = result.value;
      setPreviews(next);
    });
    return () => controller.abort();
  }, [api, set.id, previewMaterials]);

  const follow = (event: MouseEvent<HTMLAnchorElement>, path: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  };
  const recommendations = [
    { path: root + "/chat/new", title: "问问小C", caption: "从问题出发", image: "pictogram-chat.svg", tone: "chat", Icon: MessageCircle },
    { path: firstMaterial ? materialPath(set.id, firstMaterial.id) : root + "/materials", title: "阅读资料", caption: "温故知新", image: "pictogram-read.svg", tone: "read", Icon: BookOpen },
    slim ? {path:root+'/study-plan',title:'学习计划',caption:'把资料变成每天的安排',image:'study-path.svg',tone:'cards',Icon:Route} : { path: root + "/flashcards", title: "闪卡", caption: summary?.dueCardCount ? `${summary.dueCardCount} 张等待复习` : "记住关键知识", image: "pictogram-flashcards.svg", tone: "cards", Icon: Layers },
  ];
  const quickActions = [
    { title: "上传资料", path: root + "/materials?upload=1", Icon: Upload },
    { title: "生成笔记", path: root + "/notes", Icon: FileText },
    { title: "开始测验", path: root + "/practice", Icon: ClipboardCheck },
    { title: "学习计划", path: root + "/study-plan", Icon: Route },
  ].filter(action=>!slim||['上传资料','学习计划'].includes(action.title));

  return <div className="cloud-page trial-overview">
    <header className="trial-overview-heading">
      <div className="trial-overview-cover"><img src="/assets/studyc/studyset-cover.png" alt="" /></div>
      <div className="trial-overview-title">
        <div className="trial-overview-title-row"><h1>{set.title}</h1><SetActions slim={slim} set={set} onRename={onRename} onNavigate={onNavigate} /></div>
        <div className="trial-overview-facts" aria-label="学习集内容统计">
          <span><BookOpen size={17} /><b>{summary?.materialCount ?? "—"}</b> 份资料</span>
          {!slim ? <><span><Layers size={17} /><b>{summary?.deckCount ?? "—"}</b> 套闪卡</span>
          <span><ClipboardCheck size={17} /><b>{summary?.quizCount ?? "—"}</b> 份测验</span>
          {summary?.noteCount ? <span><FileText size={16} /><b>{summary.noteCount}</b> 篇笔记</span> : null}
          </> : <span><CalendarDays size={17}/><b>{summary?.pendingTaskCount ?? '—'}</b> 项待学任务</span>}
        </div>
      </div>
    </header>
    {detailError ? <div className="trial-overview-error" role="alert"><span>{detailError}</span><button className="btn" onClick={() => setRevision(value => value + 1)}><RefreshCw size={14} />重试</button></div> : null}
    {slim ? <CourseEntry onNavigate={onNavigate}/> : <section className="trial-overview-learning" aria-labelledby="trial-overview-learning-title">
      <div className="trial-overview-section-heading">
        <h2 id="trial-overview-learning-title"><Route size={18} />你的学习计划</h2>
        <a className="btn" href={root + "/study-plan"} onClick={event => follow(event, root + "/study-plan")}>查看完整学习计划</a>
      </div>
      <div className="trial-overview-plan-tabs">
        <a className="is-selected" href={slim ? root+"/study-plan" : summary?.continue?.href ?? root + "/study-plan"} onClick={event => follow(event, slim ? root+"/study-plan" : summary?.continue?.href ?? root + "/study-plan")}><span>01</span>{summary?.continue?.label ?? "开始今天的学习"}</a>
        {summary && summary.pendingTaskCount > 0 ? <a href={root + "/study-plan"} onClick={event => follow(event, root + "/study-plan")}><CalendarDays size={15} />{summary.pendingTaskCount} 项任务待完成</a> : null}
        {summary?.lastStudiedAt ? <span className="trial-overview-last-study"><Clock3 size={14} />上次学习 {studyDate(summary.lastStudiedAt)}</span> : null}
      </div>
      <div className="trial-overview-recommendation">
        <div className="trial-overview-recommendation-heading">
          <div><p>{summary?.continue ? "从上次停下的地方，继续前进" : "从你的资料出发，选择一种学习方式"}</p><h3><span className="trial-overview-topic-marker" />{summary?.continue?.label ?? (summary?.materialCount === 0 ? "添加第一份资料，开始学习" : "找到适合你的学习节奏")}</h3></div>
          {summary?.continue ? <a className="trial-overview-resume" href={slim ? root+"/study-plan" : summary.continue.href} onClick={event => follow(event, slim ? root+"/study-plan" : summary.continue!.href)}>继续学习<ArrowRight size={15} /></a> : null}
        </div>
        <div className="trial-overview-recommendation-grid">
          {recommendations.map(({ path, title, caption, image, tone, Icon }) => <a className={`trial-overview-modality is-${tone}`} key={title} href={path} onClick={event => follow(event, path)}>
            <span className="trial-overview-modality-caption">{caption}</span>
            <div className="trial-overview-modality-art"><img src={`/assets/studyc/${image}`} alt="" /></div>
            <span className="trial-overview-modality-label"><Icon size={20} />{title}<ArrowRight size={15} /></span>
          </a>)}
        </div>
        {!slim ? <button className="btn trial-overview-explore" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "收起" : "探索更多"}<ChevronDown size={15} /></button> : null}
        {!slim && expanded ? <div className="trial-overview-more-tools">
          <a href={root + "/notes"} onClick={event => follow(event, root + "/notes")}><FileText size={17} />生成笔记<ArrowRight size={15} /></a>
          <a href={root + "/practice"} onClick={event => follow(event, root + "/practice")}><ClipboardCheck size={17} />测验与考试<ArrowRight size={15} /></a>
          <a href={root + "/mistakes"} onClick={event => follow(event, root + "/mistakes")}><BookOpen size={17} />错题重练<ArrowRight size={15} /></a>
        </div> : null}
      </div>
    </section>}
    <section className="trial-overview-quick" aria-labelledby="trial-overview-quick-title">
      <div className="trial-overview-section-heading"><h2 id="trial-overview-quick-title">按你的方式学习</h2></div>
      <div className="trial-overview-quick-grid">{quickActions.map(({ title, path, Icon }) => <a key={title} href={path} onClick={event => follow(event, path)}><span><Icon size={22} /></span><strong>{title}</strong></a>)}</div>
    </section>
    <section className="trial-overview-materials" aria-labelledby="trial-overview-materials-title">
      <div className="trial-overview-section-heading"><h2 id="trial-overview-materials-title">你的资料</h2><a className="trial-overview-see-all" href={root + "/materials"} onClick={event => follow(event, root + "/materials")}>查看全部<ArrowRight size={15} /></a></div>
      {materials.loading ? <p className="trial-overview-loading" role="status">正在读取资料…</p> : null}
      {materials.error ? <div className="trial-overview-error" role="alert"><span>{materials.error}</span><button className="btn" onClick={materials.reload}>重新读取资料</button></div> : null}
      {!materials.loading && !materials.error && !materials.items.length ? <a className="trial-overview-empty" href={root + "/materials"} onClick={event => follow(event, root + "/materials")}><Plus size={27} /><strong>添加第一份资料</strong><span>把笔记或 PDF 放在一起，开始学习。</span></a> : null}
      <div className="trial-overview-material-grid">{previewMaterials.map(material => <a className="trial-overview-material-card" key={material.id} href={materialPath(set.id, material.id)} onClick={event => follow(event, materialPath(set.id, material.id))}>
        <div className="trial-overview-paper-stack"><div className="trial-overview-paper"><strong>{material.title}</strong><p>{previews[material.id]?.body || "打开查看这份资料"}</p></div></div>
        <span className="trial-overview-material-label"><FileText size={17} /><strong>{material.title}</strong><ArrowRight size={14} /></span>
      </a>)}</div>
    </section>
  </div>;
}
