import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  BookOpen,
  Clock3,
  FileText,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import type { StudySet } from "../api";
import { studySetPath } from "../routes";
import { createLibraryApi, type LibrarySet, type LibrarySort } from "./api";
import SetActions, { setTone, studyDate } from "./SetActions";
import "./library-trial.css";
export default function LibraryPage({
  path,
  revision,
  onNavigate,
  onCreate,
  onRename,
  slim = false,
}: {
  path: string;
  revision: number;
  onNavigate: (path: string) => boolean;
  onCreate: () => void;
  onRename: (s: StudySet) => void;
  slim?: boolean;
}) {
  const auth = useAuth(),
    api = useMemo(() => createLibraryApi(auth.request), [auth.request]),
    params = new URLSearchParams(path.split("?")[1] ?? ""),
    query = params.get("q") ?? "",
    sort = (params.get("sort") ?? "recent") as LibrarySort;
  const [draft, setDraft] = useState(query),
    [items, setItems] = useState<LibrarySet[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [more, setMore] = useState(false),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0),
    epoch = useRef(0),
    pending = useRef(false),
    controller = useRef<AbortController | null>(null);
  useEffect(() => setDraft(query), [query]);
  useEffect(() => {
    const current = ++epoch.current,
      c = new AbortController();
    controller.current = c;
    pending.current = false;
    setLoading(true);
    setMore(false);
    setError("");
    setItems([]);
    setCursor(null);
    if (
      !["recent", "created", "title"].includes(sort) ||
      params.getAll("q").length > 1 ||
      params.getAll("sort").length > 1
    ) {
      setError("筛选地址无效，请重新选择排序或搜索。");
      setLoading(false);
      return () => c.abort();
    }
    void api
      .list({ q: query, sort }, c.signal)
      .then((p) => {
        if (current === epoch.current && !c.signal.aborted) {
          setItems(p.items);
          setCursor(p.nextCursor);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted && current === epoch.current)
          setError(e instanceof Error ? e.message : "学习集暂时无法读取。");
      })
      .finally(() => {
        if (!c.signal.aborted && current === epoch.current) setLoading(false);
      });
    return () => {
      c.abort();
      ++epoch.current;
    };
  }, [api, auth.user?.id, query, sort, revision, reload]);
  const filter = (q: string, nextSort = sort) => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    if (nextSort !== "recent") p.set("sort", nextSort);
    onNavigate("/platform/studysets" + (p.size ? "?" + p : ""));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    filter(draft);
  };
  const loadMore = async () => {
    if (!cursor || pending.current || loading || !controller.current) return;
    pending.current = true;
    setMore(true);
    const c = controller.current,
      current = epoch.current;
    setError("");
    try {
      const p = await api.list({ q: query, sort, cursor }, c.signal);
      if (current === epoch.current && !c.signal.aborted) {
        setItems((old) => [
          ...old,
          ...p.items.filter((i) => !old.some((o) => o.id === i.id)),
        ]);
        setCursor(p.nextCursor);
      }
    } catch (e) {
      if (current === epoch.current && !c.signal.aborted) {
        setError(e instanceof Error ? e.message : "读取失败，请重试。");
        const status = (e as {status?:number}).status ?? 0;
        // Stale/removed cursor entities need a new first page; transport failures
        // can safely retry the same page without discarding the loaded results.
        if (status >= 400 && status < 500) setCursor(null);
      }
    } finally {
      if (current === epoch.current && !c.signal.aborted) {
        pending.current = false;
        setMore(false);
      }
    }
  };
  return (
    <div className="cloud-page library-page trial-library">
      <h1 className="trial-library-heading">我的学习集</h1>
      <form className="trial-library-toolbar" onSubmit={submit}>
        <label className="trial-library-search">
          <Search size={18} />
          <input
            aria-label="搜索全部学习集"
            placeholder="搜索学习集…"
            maxLength={120}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" aria-label="搜索学习集">
            <ArrowRight size={17} />
          </button>
        </label>
        <label className="trial-library-sort">
          <Clock3 size={15} />
          <select
            aria-label="学习集排序"
            value={sort}
            onChange={(e) => filter(draft, e.target.value as LibrarySort)}
          >
            <option value="recent">最近活动</option>
            <option value="created">最近创建</option>
            <option value="title">名称排序</option>
          </select>
        </label>
        {!slim ? <><button
          className="btn trial-library-secondary"
          type="button"
          onClick={() => onNavigate("/platform/search")}
        >
          <FileText size={16} />
          查找资料
        </button>
        <button
          className="btn trial-library-secondary"
          type="button"
          onClick={() => onNavigate("/platform/folders")}
        >
          <FolderPlus size={16} />
          文件夹
        </button>
        </> : null}
        <button
          className="icon-button trial-library-refresh"
          type="button"
          title="刷新学习集"
          aria-label="刷新学习集列表"
          disabled={loading}
          onClick={() => setReload((v) => v + 1)}
        >
          <RefreshCw size={17} />
        </button>
        <button type="button" className="btn btn-black trial-library-create" onClick={onCreate}>
          <Plus size={16} />
          创建学习集
        </button>
      </form>
      {loading ? (
        <div className="cloud-loading" role="status">
          正在读取学习集…
        </div>
      ) : null}
      {error ? (
        <div className="cloud-error" role="alert">
          <p>{error}</p>
          <button
            className="btn"
            onClick={() => (cursor ? void loadMore() : setReload((v) => v + 1))}
          >
            重试
          </button>
        </div>
      ) : null}
      {!loading && !error && !items.length && query ? (
        <section className="trial-library-empty">
          <FolderPlus size={32} />
          <h2>没有找到匹配的学习集</h2>
          <p>试试更短的名称，或清除关键词查看全部学习集。</p>
          <button
            className="btn btn-black"
            onClick={() => filter("")}
          >
            查看全部学习集
          </button>
        </section>
      ) : null}
      <div className="trial-library-grid" aria-label="学习集书架">
        {!query && !loading && !error ? (
          <button className="trial-library-new" onClick={onCreate}>
            <span className="trial-new-book" aria-hidden="true">
              <svg viewBox="0 0 160 220" className="trial-new-outline">
                <path d="M18 1H142Q159 1 159 18V78Q159 87 152 92Q146 96 146 103V145Q146 153 153 158Q159 163 159 171V202Q159 219 142 219H18Q1 219 1 202V18Q1 1 18 1Z" />
              </svg>
              <span className="trial-new-plus"><Plus size={23} strokeWidth={1.25} /></span>
            </span>
            <strong>创建学习集</strong>
            <small>从任意一份资料开始</small>
          </button>
        ) : null}
        {items.map((item) => (
          <article
            className={`trial-library-book tone-${setTone(item.id)}`}
            key={item.id}
            data-study-set-id={item.id}
          >
            <SetActions
              slim={slim}
              set={item}
              onRename={onRename}
              onNavigate={onNavigate}
            />
            <a
              className="trial-library-book-link"
              href={studySetPath(item.id)}
              onClick={(e) => {
                if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                  e.preventDefault();
                  onNavigate(studySetPath(item.id));
                }
              }}
            >
              <span className="trial-book-cover" aria-hidden="true">
                <span className="trial-book-front"><BookOpen size={25} strokeWidth={1.2} /></span>
              </span>
              <h2>{item.title}</h2>
            </a>
            <div className="trial-book-meta">
              <span aria-label={`${item.summary.materialCount} 份资料`} title={`${item.summary.materialCount} 份资料`}>
                <FileText size={13} />
                {item.summary.materialCount}
              </span>
              <span className="trial-book-meta-divider" aria-hidden="true">|</span>
              <span>{item.summary.lastStudiedAt
                ? "学习于 " + studyDate(item.summary.lastStudiedAt)
                : "更新于 " + studyDate(item.updatedAt)}</span>
            </div>
            {item.summary.continue ? (
              <a
                className="trial-book-resume"
                href={slim ? studySetPath(item.id)+"/study-plan" : item.summary.continue.href}
                onClick={(e) => {
                  if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    onNavigate(slim ? studySetPath(item.id)+"/study-plan" : item.summary.continue!.href);
                  }
                }}
              >
                继续学习
                <ArrowRight size={14} />
              </a>
            ) : null}
          </article>
        ))}
      </div>
      {!loading && !error && !items.length && !query ? (
        <p className="trial-library-first-note">为课程、考试或感兴趣的主题创建一个学习集，把资料放在一起。</p>
      ) : null}
      {cursor ? (
        <div className="cloud-load-more">
          <button
            className="btn"
            disabled={more || loading}
            onClick={() => void loadMore()}
          >
            {more ? "正在加载…" : "加载更多学习集"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
