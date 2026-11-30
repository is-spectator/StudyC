import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Menu,
  MessageCircle,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import {
  createStudyApi,
  type StudySet,
  type MaterialSummary,
  type TextMaterial,
  type SourceFile,
} from "../study/api";
import {
  errorText,
  jobError,
  orderedTasks,
  today,
  type Build,
  type Task,
  type GenerationInput,
  type Source,
} from "./model";
import Modal from "./Modal";
import SlimChat from "./SlimChat";

type Page = "dashboard" | "materials" | "plan" | "chat";
const pagePath = {
  dashboard: "/",
  materials: "/materials",
  plan: "/plan",
  chat: "/chat",
};
function readRoute() {
  const p = window.location.pathname,
    query = new URLSearchParams(window.location.search);
  return {
    page: (Object.keys(pagePath).find((key) => pagePath[key as Page] === p) ??
      "dashboard") as Page,
    space: query.get("space") ?? "",
    thread: query.get("thread") ?? undefined,
    build: query.get("plan") ?? undefined,
  };
}
const titles = {
  dashboard: "学习概览",
  materials: "我的资料",
  plan: "学习计划",
  chat: "AI 聊天",
};
const dateLabel = (value: string) =>
  new Date(value + "T12:00:00").toLocaleDateString("zh-CN", {
    month: "long",
    day: "numeric",
  });
const definite = (e: unknown) =>
  e instanceof AuthApiError &&
  [400, 403, 404, 409, 413, 422, 429].includes(e.status);
function Mark({ small = false }: { small?: boolean }) {
  return (
    <span className={"brand-mark" + (small ? " small" : "")}>
      C<span>✳</span>
    </span>
  );
}
function ErrorBox({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="error-box" role="alert">
      <span>{message}</span>
      {onRetry ? (
        <button className="text-button" onClick={onRetry}>
          <RefreshCw size={14} />
          再试一次
        </button>
      ) : null}
    </div>
  );
}

export default function SlimApp() {
  const auth = useAuth(),
    account = auth.user?.id;
  if (!account) return <Login />;
  const hidden = auth.status !== "authenticated";
  return (
    <>
      <div hidden={hidden} inert={hidden}>
        <Spaces key={account} />
      </div>
      {hidden ? (
        <div className="auth-pending">
          <Mark />
          <p>
            {auth.status === "unavailable" ? auth.message : "正在确认账户…"}
          </p>
          {auth.status === "unavailable" ? (
            <button className="primary" onClick={() => void auth.refresh()}>
              重新连接
            </button>
          ) : (
            <LoaderCircle className="spin" />
          )}
        </div>
      ) : null}
    </>
  );
}
function Login() {
  const auth = useAuth(),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const checking = ["checking", "verifying"].includes(auth.status);
  async function login(local = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await auth.authenticate({
        email: local ? "learner-a@studyc.local" : email.trim(),
        password: local ? "local-acceptance" : password,
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <section className="login-story">
        <a className="wordmark" href="/">
          <Mark small />
          StudyC <em>slim</em>
        </a>
        <div className="login-story-copy">
          <p className="eyebrow">LESS TO MANAGE. MORE TO LEARN.</p>
          <h1>
            资料有了。
            <br />
            下一步，也有了。
          </h1>
          <p>
            把散落的学习资料，
            <br />
            变成每天能走完的一小步。
          </p>
          <div className="login-journey">
            <span>
              <FileText size={20} />
              你的资料
            </span>
            <i />
            <span>
              <Sparkles size={20} />
              清晰的计划
            </span>
            <i />
            <span>
              <Check size={20} />
              每天一点
            </span>
          </div>
          <div className="paper-stack">
            <div className="paper-back" />
            <div className="paper-front">
              <small>YOUR NEXT CHAPTER</small>
              <h3>今天，就从这里开始。</h3>
              {["读懂一个关键概念", "用自己的话解释一次", "把疑问留给小C"].map(
                (t, i) => (
                  <p key={t}>
                    <span>
                      {i === 0 ? (
                        <Check size={13} />
                      ) : (
                        String(i + 1).padStart(2, "0")
                      )}
                    </span>
                    {t}
                  </p>
                ),
              )}
              <footer>
                <span>一点点，学进去。</span>
                <span>↗</span>
              </footer>
            </div>
            <span className="paper-star">✳</span>
          </div>
        </div>
        <footer>
          A little structure. A little curiosity. A lot of possibility.
        </footer>
      </section>
      <section className="login-form-wrap">
        <div className="login-form">
          <span className="eyebrow">WELCOME TO YOUR STUDY SPACE</span>
          <h2>开始你的下一步。</h2>
          <p>使用 Clyna 账户登录 StudyC。</p>
          {checking ? (
            <div className="loading-row">
              <LoaderCircle className="spin" />
              正在确认账户…
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void login();
              }}
            >
              <label>
                邮箱
                <input
                  autoFocus
                  required
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label>
                密码
                <input
                  required
                  type="password"
                  autoComplete="current-password"
                  placeholder="输入你的密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
              </label>
              {error ? <ErrorBox message={error} /> : null}
              {auth.status === "unavailable" ? (
                <ErrorBox
                  message={auth.message}
                  onRetry={() => void auth.refresh()}
                />
              ) : null}
              <button className="primary full" disabled={busy}>
                {busy ? (
                  <LoaderCircle size={17} className="spin" />
                ) : (
                  "登录并继续"
                )}
                <ArrowRight size={17} />
              </button>
            </form>
          )}
          <p className="register-link">
            还没有账户？
            <a href="https://clyna.ai/?auth=register&product=studyc">
              前往 Clyna 注册 <ArrowUpRight size={12} />
            </a>
          </p>
          {import.meta.env.DEV &&
          import.meta.env.VITE_LOCAL_ACCEPTANCE === "1" ? (
            <div className="local-login">
              <span>本地体验 · 独立测试资料</span>
              <button
                className="secondary full"
                disabled={busy || checking}
                onClick={() => void login(true)}
              >
                进入体验账户 <ArrowRight size={15} />
              </button>
            </div>
          ) : null}
          <div className="login-bottom">
            <span className="mini-dot" />
            你的资料，留在自己的学习空间。
          </div>
        </div>
      </section>
    </div>
  );
}
function Spaces() {
  const auth = useAuth(),
    api = useMemo(() => createStudyApi(auth.request), [auth.request]);
  const [route, setRoute] = useState(readRoute),
    [spaces, setSpaces] = useState<StudySet[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [creating, setCreating] = useState(false),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false);
  const newIntent = useRef<{ clientRequestId: string; title: string } | null>(
      null,
    ),
    [pendingCreate, setPendingCreate] = useState(false);
  useEffect(() => {
    const pop = () => setRoute(readRoute());
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      let cursor: string | undefined,
        all: StudySet[] = [];
      do {
        const p = await api.listSets(cursor, c.signal);
        all.push(...p.items);
        cursor = p.nextCursor ?? undefined;
      } while (cursor);
      if (!c.signal.aborted) setSpaces(all);
    })()
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [api, revision]);
  const current =
    spaces.find((s) => s.id === route.space) ??
    (!route.space ? spaces[0] : undefined);
  const navigate = useCallback(
    (
      page: Page,
      space: string,
      thread?: string,
      build?: string,
      replace = false,
    ) => {
      const q = new URLSearchParams();
      q.set("space", space);
      if (thread) q.set("thread", thread);
      if (build) q.set("plan", build);
      window.history[replace ? "replaceState" : "pushState"](
        {},
        "",
        pagePath[page] + "?" + q,
      );
      setRoute(readRoute());
    },
    [],
  );
  useEffect(() => {
    if (current && !route.space)
      navigate(route.page, current.id, route.thread, route.build, true);
  }, [current?.id, route.space, navigate]);
  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    newIntent.current ??= {
      clientRequestId: crypto.randomUUID(),
      title: name.trim(),
    };
    try {
      const s = await api.createSet(newIntent.current);
      newIntent.current = null;
      setPendingCreate(false);
      setSpaces((old) => [s, ...old]);
      setCreating(false);
      setName("");
      navigate("materials", s.id);
    } catch (e) {
      if (definite(e)) {
        newIntent.current = null;
        setPendingCreate(false);
      } else setPendingCreate(true);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  if (loading && !spaces.length)
    return (
      <div className="auth-pending">
        <Mark />
        <p>正在打开学习空间…</p>
        <LoaderCircle className="spin" />
      </div>
    );
  if (!current)
    return (
      <div className="empty-workspace">
        <a className="wordmark">
          <Mark small />
          StudyC <em>slim</em>
        </a>
        <h1>
          {error
            ? "空间暂时没有打开"
            : route.space
              ? "没有找到这个学习空间"
              : "给下一段学习，留个位置。"}
        </h1>
        <p>{error || "从一份资料开始，慢慢整理出自己的学习节奏。"}</p>
        {error ? (
          <button
            className="secondary"
            onClick={() => setRevision((v) => v + 1)}
          >
            重新读取
          </button>
        ) : null}
        {route.space && spaces.length ? (
          <button
            className="secondary"
            onClick={() => navigate("dashboard", spaces[0]!.id)}
          >
            回到我的学习空间 <ArrowRight size={15} />
          </button>
        ) : null}
        <form onSubmit={create}>
          <input
            aria-label="学习空间名称"
            required
            maxLength={60}
            placeholder="例如：我的学习空间"
            value={name}
            disabled={pendingCreate}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="primary" disabled={busy}>
            {pendingCreate ? "核对上次创建" : "创建学习空间"}
            <ArrowRight size={16} />
          </button>
        </form>
        <button className="text-button" onClick={() => void auth.logout()}>
          退出登录
        </button>
      </div>
    );
  return (
    <>
      <Workspace
        key={current.id}
        space={current}
        spaces={spaces}
        route={route}
        navigate={navigate}
        onNewSpace={() => setCreating(true)}
      />
      {creating ? (
        <Modal
          title="新建学习空间"
          onClose={() => {
            if (!busy && !pendingCreate) setCreating(false);
          }}
        >
          <form onSubmit={create}>
            <p className="muted">给一个科目、课程或学习目标一个独立的地方。</p>
            <label>
              空间名称
              <input
                required
                maxLength={60}
                value={name}
                disabled={pendingCreate || busy}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：产品设计入门"
              />
            </label>
            {error ? <ErrorBox message={error} /> : null}
            <button className="primary full" disabled={busy}>
              {pendingCreate ? "核对上次创建" : "创建空间"}
              <ArrowRight size={16} />
            </button>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
type Route = ReturnType<typeof readRoute>;
function Workspace({
  space,
  spaces,
  route,
  navigate,
  onNewSpace,
}: {
  space: StudySet;
  spaces: StudySet[];
  route: Route;
  navigate: (
    page: Page,
    space: string,
    thread?: string,
    build?: string,
    replace?: boolean,
  ) => void;
  onNewSpace: () => void;
}) {
  const auth = useAuth(),
    api = useMemo(() => createStudyApi(auth.request), [auth.request]),
    root = `/v1/study/sets/${space.id}`;
  const [materials, setMaterials] = useState<MaterialSummary[]>([]),
    [files, setFiles] = useState<SourceFile[]>([]),
    [builds, setBuilds] = useState<Build[]>([]),
    [tasks, setTasks] = useState<Task[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [revision, setRevision] = useState(0),
    [upload, setUpload] = useState(false),
    [generate, setGenerate] = useState(false),
    [reader, setReader] = useState<Source | null>(null),
    [chatOpen, setChatOpen] = useState(false),
    [mobileNav, setMobileNav] = useState(false),
    [chatSeed, setChatSeed] = useState<{
      id: string;
      question: string;
      sourceId?: string;
    }>(),
    [filter, setFilter] = useState("");
  const controller = useRef(new AbortController()),
    lock = useRef(false),
    [mutating, setMutating] = useState(false),
    taskIntent = useRef<{
      task: Task;
      body: {
        clientRequestId: string;
        version: number;
        manualCompleted: boolean;
      };
    } | null>(null),
    [taskPending, setTaskPending] = useState(false),
    saveLock = useRef(false),
    [saveError, setSaveError] = useState("");
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const active =
    builds.find((b) => b.id === route.build) ??
    builds.find(
      (b) => !["failed", "cancelled", "interrupted"].includes(b.job.status),
    ) ??
    builds[0] ??
    null;
  const done = tasks.filter((t) => !!t.manualCompletedAt).length,
    ordered = orderedTasks(active, tasks),
    next = ordered.find((t) => !t.manualCompletedAt && !t.cancelledAt),
    nextIndex = next ? active!.taskIds.indexOf(next.id) : 0;
  const saved = active?.planId,
    total = ordered.length,
    percentage = total ? Math.round((done / total) * 100) : 0;
  const upsert = (b: Build) =>
    setBuilds((old) =>
      [b, ...old.filter((x) => x.id !== b.id)].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    );
  const go = (page: Page, build = route.build) => {
    navigate(page, space.id, route.thread, build);
    setMobileNav(false);
  };
  useEffect(() => {
    document.title = titles[route.page] + " · StudyC Slim";
    window.scrollTo(0, 0);
  }, [route.page, route.build]);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      let list: MaterialSummary[] = [],
        cursor: string | undefined;
      do {
        const page = await api.listMaterials(space.id, cursor, c.signal);
        list.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return Promise.all([
        Promise.resolve(list),
        api.listFiles(space.id, c.signal),
        auth.request<{ items: Build[] }>(root + "/slim-plans", {
          signal: c.signal,
        }),
      ]);
    })()
      .then(([m, f, b]) => {
        if (!c.signal.aborted) {
          setMaterials(m);
          setFiles(f);
          setBuilds(b.items);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [api, root, space.id, auth.request, revision]);
  useEffect(() => {
    const c = new AbortController();
    setTasks([]);
    if (!active?.planId) return;
    void auth
      .request<{ items: Task[]; nextCursor: string | null }>(
        `${root}/plans/${active.planId}/tasks`,
        { signal: c.signal },
      )
      .then((p) => {
        if (!c.signal.aborted) setTasks(p.items);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      });
    return () => c.abort();
  }, [active?.planId, root, auth.request, revision]);
  async function saveBuild(b: Build) {
    if (saveLock.current) return;
    saveLock.current = true;
    setSaveError("");
    try {
      const value = await auth.request<{ build: Build }>(
        `${root}/slim-plans/${b.id}/save`,
        { method: "POST", body: {}, signal: controller.current.signal },
      );
      if (!controller.current.signal.aborted) {
        upsert(value.build);
        setNotice("学习计划已保存，从第一天开始吧。");
      }
    } catch (e) {
      if (!controller.current.signal.aborted) setSaveError(errorText(e));
    } finally {
      saveLock.current = false;
    }
  }
  useEffect(() => {
    if (!active) return;
    if (active.job.status === "succeeded" && !active.planId) {
      void saveBuild(active);
      return;
    }
    if (!["queued", "running"].includes(active.job.status)) return;
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await auth.request<{ build: Build }>(
          `${root}/slim-plans/${active.id}`,
          { signal: c.signal },
        );
        if (c.signal.aborted) return;
        upsert(value.build);
        if (["queued", "running"].includes(value.build.job.status))
          timer = setTimeout(poll, 1500);
      } catch (e) {
        if (!c.signal.aborted) setError(errorText(e));
      }
    };
    timer = setTimeout(poll, 800);
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [
    active?.id,
    active?.job.status,
    active?.planId,
    revision,
    root,
    auth.request,
  ]);
  async function toggleTask(task: Task) {
    if (lock.current || !active?.planId) return;
    lock.current = true;
    setMutating(true);
    setError("");
    taskIntent.current ??= {
      task,
      body: {
        clientRequestId: crypto.randomUUID(),
        version: task.version,
        manualCompleted: !task.manualCompletedAt,
      },
    };
    try {
      const value = await auth.request<{ task: Task }>(
        `${root}/plans/${active.planId}/tasks/${taskIntent.current.task.id}`,
        {
          method: "PATCH",
          body: taskIntent.current.body,
          signal: controller.current.signal,
        },
      );
      if (!controller.current.signal.aborted) {
        setTasks((old) =>
          old.map((t) => (t.id === value.task.id ? value.task : t)),
        );
        taskIntent.current = null;
        setTaskPending(false);
      }
    } catch (e) {
      if (!controller.current.signal.aborted) {
        if (definite(e)) {
          taskIntent.current = null;
          setTaskPending(false);
          if (e instanceof AuthApiError && e.status === 409)
            setRevision((v) => v + 1);
        } else setTaskPending(true);
        setError(errorText(e));
      }
    } finally {
      lock.current = false;
      if (!controller.current.signal.aborted) setMutating(false);
    }
  }
  const retryId = useRef<string | null>(null);
  async function jobAction(kind: "retry" | "cancel") {
    if (lock.current || !active) return;
    lock.current = true;
    setMutating(true);
    setError("");
    try {
      if (kind === "retry") retryId.current ??= crypto.randomUUID();
      await auth.request(`${root}/generations/${active.id}/${kind}`, {
        method: "POST",
        body: kind === "retry" ? { clientRequestId: retryId.current } : {},
        signal: controller.current.signal,
      });
      retryId.current = null;
      const value = await auth.request<{ build: Build }>(
        `${root}/slim-plans/${active.id}`,
        { signal: controller.current.signal },
      );
      if (!controller.current.signal.aborted) upsert(value.build);
    } catch (e) {
      if (!controller.current.signal.aborted) setError(errorText(e));
    } finally {
      lock.current = false;
      if (!controller.current.signal.aborted) setMutating(false);
    }
  }
  function ask(question?: string, sourceId?: string) {
    if (question) setChatSeed({ id: crypto.randomUUID(), question, sourceId });
    setChatOpen(true);
  }
  async function readMaterial(m: MaterialSummary) {
    setError("");
    try {
      const s = await api.getMaterial(
        space.id,
        m.id,
        controller.current.signal,
      );
      if (!controller.current.signal.aborted)
        setReader({
          sourceId: m.id,
          materialId: m.id,
          title: s.title,
          body: s.body,
          version: s.version,
        });
    } catch (e) {
      if (!controller.current.signal.aborted) setError(errorText(e));
    }
  }
  const progress = (
    <>
      <div className="progress-label">
        <span>
          {done} / {total} 天已完成
        </span>
        <strong>{percentage}%</strong>
      </div>
      <div className="progress-track">
        <i style={{ width: percentage + "%" }} />
      </div>
    </>
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNav(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const sourceWarning = active?.job.inputSnapshot?.sources.some(
    (s) => s.coverage,
  );
  return (
    <div
      className={
        "slim-shell" + (chatOpen || route.page === "chat" ? " has-chat" : "")
      }
    >
      {mobileNav ? (
        <button
          className="sidebar-backdrop"
          aria-label="关闭导航"
          onClick={() => setMobileNav(false)}
        />
      ) : null}
      <aside className={"slim-sidebar" + (mobileNav ? " is-open" : "")}>
        <button
          className="sidebar-close icon-button"
          aria-label="收起导航"
          onClick={() => setMobileNav(false)}
        >
          <X size={18} />
        </button>
        <a
          className="wordmark"
          href={"/?space=" + space.id}
          onClick={(e) => {
            e.preventDefault();
            go("dashboard");
          }}
        >
          <Mark small />
          StudyC <em>slim</em>
        </a>
        <div className="space-selector">
          <span>当前学习空间</span>
          <label>
            <FolderOpen size={16} />
            <select
              aria-label="切换学习空间"
              value={space.id}
              onChange={(e) => navigate("dashboard", e.target.value)}
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            <ChevronDown size={13} />
          </label>
        </div>
        <nav aria-label="主要导航">
          {(
            [
              { page: "dashboard", icon: LayoutDashboard },
              { page: "materials", icon: FolderOpen },
              { page: "plan", icon: BookOpen },
            ] as const
          ).map(({ page, icon: Icon }) => (
            <a
              key={page}
              href={pagePath[page] + "?space=" + space.id}
              className={route.page === page ? "active" : ""}
              onClick={(e) => {
                e.preventDefault();
                go(page);
              }}
            >
              <Icon size={19} />
              {titles[page]}
              {page === "materials" ? <small>{materials.length}</small> : null}
            </a>
          ))}
        </nav>
        <button className="sidebar-upload" onClick={() => setUpload(true)}>
          <Plus size={17} />
          上传资料
        </button>
        <div className="sidebar-space" />
        <div className="sidebar-tip">
          <span>✳</span>
          <p>
            不用一次学完。
            <br />
            今天，往前一点就好。
          </p>
        </div>
        <button
          className={"sidebar-chat" + (route.page === "chat" ? "active" : "")}
          onClick={() => go("chat")}
        >
          <MessageCircle size={18} />
          <span>问问小C</span>
          <ArrowUpRight size={15} />
        </button>
        <footer>
          <span className="account-avatar">C</span>
          <div>
            <strong>我的账户</strong>
            <small>Clyna 账户</small>
          </div>
          <button
            className="icon-button"
            aria-label="退出登录"
            onClick={() => void auth.logout()}
          >
            <LogOut size={16} />
          </button>
        </footer>
      </aside>
      <div className="slim-workspace">
        <header className="topbar">
          <div>
            <button
              className="icon-button mobile-menu"
              aria-label="打开导航"
              onClick={() => setMobileNav((v) => !v)}
            >
              <Menu size={19} />
            </button>
            <span>{space.title}</span>
            <ChevronRight size={13} />
            <strong>{titles[route.page]}</strong>
          </div>
          <button
            className="assistant-toggle"
            onClick={() => setChatOpen((v) => !v)}
          >
            <span className="status-dot" />
            <MessageCircle size={16} />
            小C在这里
            <ChevronRight size={13} />
          </button>
        </header>
        <main
          className={"slim-main" + (route.page === "chat" ? " chat-main" : "")}
        >
          {error ? (
            <ErrorBox
              message={error}
              onRetry={() =>
                taskPending && taskIntent.current
                  ? void toggleTask(taskIntent.current.task)
                  : setRevision((v) => v + 1)
              }
            />
          ) : null}
          {notice ? (
            <p className="notice" role="status">
              <Check size={14} />
              {notice}
              <button aria-label="关闭提示" onClick={() => setNotice("")}>
                <X size={12} />
              </button>
            </p>
          ) : null}
          {route.page === "chat" ? (
            <div className="chat-page-intro">
              <span className="eyebrow">THINK IT THROUGH</span>
              <h1>从一个好问题开始。</h1>
              <p>资料里的重点、计划里的难点，和小C一起想明白。</p>
            </div>
          ) : null}
          {route.page === "dashboard" ? (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">YOUR LEARNING, A LITTLE CLEARER</p>
                  <h1>把下一步，变得简单。</h1>
                  <p>你的资料、学习计划和一点点进步，都在这里。</p>
                </div>
                <span className="today-label">{dateLabel(today())}</span>
              </div>
              <section className="dashboard-hero">
                <div>
                  <span className="pill">
                    <span className="mini-dot" />
                    {saved ? "接着上次，继续往前" : "从资料，到自己的学习节奏"}
                  </span>
                  <h2>
                    {saved
                      ? next
                        ? `今天，读懂一个新重点。`
                        : "这段学习，已经走完了。"
                      : "有资料，也有方向。"}
                  </h2>
                  <p>
                    {saved
                      ? next
                        ? next.title
                        : "所有任务都已勾选完成。回顾一下收获，或开始下一段学习。"
                      : "上传课程讲义、读书笔记或一份 PDF。小C会帮你梳理重点，安排每天的学习任务。"}
                  </p>
                  <div className="hero-actions">
                    <button
                      className="primary"
                      onClick={() =>
                        saved
                          ? go("plan")
                          : materials.length
                            ? setGenerate(true)
                            : setUpload(true)
                      }
                    >
                      {saved
                        ? "继续学习"
                        : materials.length
                          ? "生成我的学习计划"
                          : "上传第一份资料"}
                      <ArrowRight size={17} />
                    </button>
                    {saved ? (
                      <button
                        className="text-button"
                        onClick={() =>
                          ask("请根据这些资料，帮我回顾已经学习的重点。")
                        }
                      >
                        和小C聊聊
                        <ArrowUpRight size={14} />
                      </button>
                    ) : (
                      <span>按自己的时间，慢慢来。</span>
                    )}
                  </div>
                </div>
                <div className="hero-art" aria-hidden="true">
                  <span className="art-star">✳</span>
                  <div className="mini-paper">
                    <small>ONE STEP AT A TIME</small>
                    <strong>学习，有迹可循。</strong>
                    <span>
                      <i>
                        <Check size={10} />
                      </i>
                      整理你的资料
                    </span>
                    <span>
                      <i>02</i>找到今天的重点
                    </span>
                    <span>
                      <i>03</i>把疑问问明白
                    </span>
                    <b />
                  </div>
                  <span className="art-note">
                    <Sparkles size={15} />
                    你的节奏，刚刚好。
                  </span>
                </div>
              </section>
              <section className="overview-grid">
                <article className="overview-card">
                  <span className="metric-icon">
                    <FileText size={19} />
                  </span>
                  <div>
                    <span>准备好的资料</span>
                    <strong>
                      {materials.length}
                      <small>份</small>
                    </strong>
                    <p>一切学习的起点</p>
                  </div>
                </article>
                <article className="overview-card">
                  <span className="metric-icon lilac">
                    <BookOpen size={19} />
                  </span>
                  <div>
                    <span>当前学习计划</span>
                    <strong>
                      {saved ? active!.days : 0}
                      <small>天</small>
                    </strong>
                    <p>
                      {saved
                        ? `每天约 ${active!.dailyMinutes} 分钟`
                        : "从适合你的安排开始"}
                    </p>
                  </div>
                </article>
                <article className="overview-card">
                  <span className="metric-icon peach">
                    <Check size={19} />
                  </span>
                  <div>
                    <span>已完成的任务</span>
                    <strong>
                      {done}
                      <small>/ {total}</small>
                    </strong>
                    <p>记录自己走过的每一步</p>
                  </div>
                </article>
              </section>
              <div className="dashboard-bottom">
                <section className="next-step">
                  <header>
                    <div>
                      <p className="eyebrow">ONE SMALL STEP</p>
                      <h2>{saved ? "你的下一步" : "这样开始，就很好"}</h2>
                    </div>
                    {saved ? (
                      <button
                        className="text-button"
                        onClick={() => go("plan")}
                      >
                        完整计划
                        <ArrowRight size={14} />
                      </button>
                    ) : null}
                  </header>
                  {saved ? (
                    <>
                      <span className="day-badge">
                        DAY{" "}
                        {String(next ? nextIndex + 1 : active!.days).padStart(
                          2,
                          "0",
                        )}
                      </span>
                      <h3>{next ? next.title : "给这段学习做个小结。"}</h3>
                      <p>
                        {next
                          ? "先阅读，再尝试用自己的话解释。遇到不确定的地方，随时问小C。"
                          : "你已经完成这份计划。试着不看资料，讲一讲自己最重要的一个收获。"}
                      </p>
                      {progress}
                      <button className="secondary" onClick={() => go("plan")}>
                        {next ? "开始这一小步" : "回顾学习计划"}
                        <ArrowRight size={15} />
                      </button>
                    </>
                  ) : (
                    <div className="start-steps">
                      {[
                        {
                          title: "放进你的资料",
                          text: "上传 PDF、TXT、Markdown，或直接粘贴文字。",
                          done: !!materials.length,
                        },
                        {
                          title: "留出一点学习时间",
                          text: "选择学几天、每天学多久，让计划适合你。",
                          done: false,
                        },
                        {
                          title: "照着计划，学一点",
                          text: "阅读、复述、问问题。每一步都算数。",
                          done: false,
                        },
                      ].map((s, i) => (
                        <div key={s.title}>
                          <i className={s.done ? "complete" : ""}>
                            {s.done ? <Check size={14} /> : i + 1}
                          </i>
                          <div>
                            <strong>{s.title}</strong>
                            <p>{s.text}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
                <section className="recent-materials">
                  <header>
                    <div>
                      <p className="eyebrow">YOUR SOURCE MATERIAL</p>
                      <h2>最近的资料</h2>
                    </div>
                    <button
                      className="text-button"
                      onClick={() => go("materials")}
                    >
                      全部资料
                      <ArrowRight size={14} />
                    </button>
                  </header>
                  {loading ? (
                    <p className="muted">正在整理资料…</p>
                  ) : (
                    materials.slice(0, 3).map((m) => (
                      <button
                        className="material-row"
                        key={m.id}
                        onClick={() => void readMaterial(m)}
                      >
                        <span className="file-icon">
                          <FileText size={19} />
                        </span>
                        <span>
                          <strong>{m.title}</strong>
                          <small>
                            学习资料 ·{" "}
                            {new Date(m.createdAt).toLocaleDateString("zh-CN")}
                          </small>
                        </span>
                        <ArrowUpRight size={15} />
                      </button>
                    ))
                  )}
                  {!loading && !materials.length ? (
                    <div className="small-empty">
                      <FileText size={28} />
                      <p>还没有资料，先上传一份吧。</p>
                    </div>
                  ) : null}
                  <button
                    className="add-material"
                    onClick={() => setUpload(true)}
                  >
                    <Plus size={16} />
                    添加一份资料
                  </button>
                </section>
              </div>
            </>
          ) : null}
          {route.page === "materials" ? (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">GOOD LEARNING STARTS HERE</p>
                  <h1>把值得学的，放在一起。</h1>
                  <p>每一份资料，都可以是下一段学习的起点。</p>
                </div>
                <button className="primary" onClick={() => setUpload(true)}>
                  <Plus size={17} />
                  上传资料
                </button>
              </div>
              <div className="material-plan-strip">
                <span className="strip-icon">
                  <Sparkles size={22} />
                </span>
                <div>
                  <strong>资料准备好了？让下一步清晰起来。</strong>
                  <p>选择资料，安排学习天数，小C会帮你生成每日计划。</p>
                </div>
                <button
                  className="secondary"
                  disabled={!materials.length}
                  onClick={() => setGenerate(true)}
                >
                  生成学习计划
                  <ArrowRight size={15} />
                </button>
              </div>
              <div className="list-toolbar">
                <h2>
                  全部资料 <span>{materials.length}</span>
                </h2>
                <input
                  aria-label="搜索资料"
                  type="search"
                  placeholder="搜索资料…"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
              <div className="materials-table">
                <div className="table-head">
                  <span>资料名称</span>
                  <span>添加时间</span>
                  <span>状态</span>
                  <span />
                </div>
                {materials
                  .filter((m) =>
                    m.title.toLowerCase().includes(filter.toLowerCase()),
                  )
                  .map((m) => (
                    <div className="table-row" key={m.id}>
                      <button onClick={() => void readMaterial(m)}>
                        <span className="file-icon">
                          <FileText size={20} />
                        </span>
                        <span>
                          <strong>{m.title}</strong>
                          <small>
                            {files.some((f) => f.materialId === m.id)
                              ? "PDF 文档"
                              : "文本资料"}
                          </small>
                        </span>
                      </button>
                      <span>
                        {new Date(m.createdAt).toLocaleDateString("zh-CN")}
                      </span>
                      <span className="ready-label">
                        <span className="mini-dot" />
                        可以学习
                      </span>
                      <button
                        className="icon-button"
                        aria-label={"阅读 " + m.title}
                        onClick={() => void readMaterial(m)}
                      >
                        <ArrowUpRight size={16} />
                      </button>
                    </div>
                  ))}
                {!materials.filter((m) =>
                  m.title.toLowerCase().includes(filter.toLowerCase()),
                ).length ? (
                  <div className="empty-state">
                    <FileText size={32} />
                    <h3>
                      {filter ? "没有找到这份资料" : "先从一份资料开始。"}
                    </h3>
                    <p>
                      {filter
                        ? "换一个关键词试试。"
                        : "上传讲义、笔记，或把想学的内容粘贴进来。"}
                    </p>
                    {!filter ? (
                      <button
                        className="secondary"
                        onClick={() => setUpload(true)}
                      >
                        上传资料
                        <Plus size={15} />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {files
                .filter((f) => f.status !== "ready")
                .map((f) => (
                  <ErrorBox
                    key={f.id}
                    message={`${f.displayName}：${({ no_extractable_text: "这份 PDF 没有可读取的文字，请使用文字版 PDF，或粘贴正文。", encrypted_pdf: "请先解密 PDF 后再上传。", invalid_pdf: "文件格式没有通过检查，请重新导出 PDF。", text_too_large: "PDF 正文过长，请分成较短的章节。", too_many_pages: "请把 PDF 分成不超过 30 页的章节。" } as Record<string, string>)[f.status] ?? "未完成解析。"}`}
                    onRetry={() => setUpload(true)}
                  />
                ))}
            </>
          ) : null}
          {route.page === "plan" ? (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">A PLAN THAT MAKES ROOM FOR YOU</p>
                  <h1>一点点，学进去。</h1>
                  <p>把大块的资料，拆成今天能完成的一小步。</p>
                </div>
                <button
                  className="secondary"
                  disabled={
                    !materials.length ||
                    (!!active &&
                      ["queued", "running"].includes(active.job.status))
                  }
                  onClick={() => setGenerate(true)}
                >
                  <Sparkles size={16} />
                  生成新计划
                </button>
              </div>
              {builds.length > 1 ? (
                <label className="plan-select">
                  查看计划
                  <select
                    value={active?.id ?? ""}
                    onChange={(e) => go("plan", e.target.value)}
                  >
                    {builds.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.job.result?.title ?? "生成中的计划"} ·{" "}
                        {dateLabel(b.startDate)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {!active ? (
                <div className="plan-empty">
                  <span className="empty-plan-icon">
                    <BookOpen size={40} />
                  </span>
                  <span className="eyebrow">YOUR NEXT CHAPTER</span>
                  <h2>你的资料，可以有一条清晰的路径。</h2>
                  <p>
                    不用先想好怎么学。选择资料、告诉小C你每天有多少时间，
                    <br />
                    我们一起把它安排成一个可以开始的计划。
                  </p>
                  <button
                    className="primary"
                    onClick={() =>
                      materials.length ? setGenerate(true) : setUpload(true)
                    }
                  >
                    {materials.length ? "生成我的学习计划" : "先上传一份资料"}
                    <ArrowRight size={16} />
                  </button>
                  <div>
                    <span>01 选择资料</span>
                    <i />
                    <span>02 安排时间</span>
                    <i />
                    <span>03 开始学习</span>
                  </div>
                </div>
              ) : ["queued", "running"].includes(active.job.status) ? (
                <div className="plan-generating">
                  <span className="generation-orbit">
                    <Sparkles size={30} />
                  </span>
                  <h2>把资料，慢慢理清。</h2>
                  <p>
                    小C正在梳理重点，安排每天适合完成的学习目标。
                    <br />
                    你可以离开页面，稍后回来查看。
                  </p>
                  <span className="pill">
                    <LoaderCircle size={14} className="spin" />
                    {active.job.status === "queued"
                      ? "正在排队"
                      : "正在阅读资料"}
                  </span>
                  <button
                    className="text-button"
                    disabled={mutating}
                    onClick={() => void jobAction("cancel")}
                  >
                    取消生成
                  </button>
                </div>
              ) : active.job.status !== "succeeded" ? (
                <div className="plan-empty">
                  <BookOpen size={36} />
                  <h2>
                    {active.job.status === "cancelled"
                      ? "这次生成已取消。"
                      : "这次计划还没准备好。"}
                  </h2>
                  <p>{jobError(active.job.errorCode)}</p>
                  {active.job.attemptCount < 3 ? (
                    <button
                      className="primary"
                      disabled={mutating}
                      onClick={() => void jobAction("retry")}
                    >
                      <RefreshCw size={15} />
                      按原设置重试
                    </button>
                  ) : (
                    <button
                      className="secondary"
                      onClick={() => setGenerate(true)}
                    >
                      调整设置，重新生成
                    </button>
                  )}
                </div>
              ) : !active.planId ? (
                <div className="plan-empty">
                  <LoaderCircle className="spin" />
                  <h2>计划已生成，正在保存…</h2>
                  {saveError ? (
                    <ErrorBox
                      message={saveError}
                      onRetry={() => void saveBuild(active)}
                    />
                  ) : null}
                </div>
              ) : (
                <>
                  <section className="plan-summary">
                    <div>
                      <span className="pill">
                        <BookOpen size={13} />
                        {active.days} 天学习安排
                      </span>
                      <h2>{active.job.result?.title}</h2>
                      <p>
                        {active.goal || "读懂核心概念，并尝试用自己的话解释。"}
                      </p>
                      <div className="plan-meta">
                        <span>{dateLabel(active.startDate)} 开始</span>
                        <span>每天约 {active.dailyMinutes} 分钟</span>
                        <span>
                          {active.job.inputSnapshot.sources.length} 份资料
                        </span>
                      </div>
                    </div>
                    <div className="plan-summary-progress">
                      <span>你的学习进度</span>
                      <strong>
                        {percentage}
                        <small>%</small>
                      </strong>
                      {progress}
                    </div>
                  </section>
                  {sourceWarning ? (
                    <p className="coverage-note">
                      部分资料较长，这份计划基于资料前部片段生成。请查看每项任务的资料依据，完整学习可按章节分别上传。
                    </p>
                  ) : null}
                  <div className="plan-days">
                    {active.job.result!.points.map((point, index) => {
                      const task = ordered[index],
                        complete = !!task?.manualCompletedAt,
                        source = active.job.inputSnapshot.sources.find(
                          (s) => s.sourceId === point.citations[0]?.sourceId,
                        );
                      return (
                        <article
                          className={
                            "day-card" + (complete ? " completed" : "")
                          }
                          key={task?.id ?? index}
                        >
                          <div className="day-number">
                            <small>DAY</small>
                            <strong>
                              {String(index + 1).padStart(2, "0")}
                            </strong>
                          </div>
                          <div className="day-content">
                            <div className="day-top">
                              <span>
                                {task?.dueDate
                                  ? dateLabel(task.dueDate)
                                  : "学习任务"}{" "}
                                · 约 {active.dailyMinutes} 分钟
                              </span>
                              <button
                                className="task-check"
                                role="checkbox"
                                aria-checked={complete}
                                aria-label={"完成第" + (index + 1) + "天任务"}
                                disabled={!task || mutating || taskPending}
                                onClick={() => task && void toggleTask(task)}
                              >
                                <span>
                                  {complete ? <Check size={12} /> : null}
                                </span>
                                {complete ? "已完成" : "标记完成"}
                              </button>
                            </div>
                            <h3>{point.text}</h3>
                            <div className="task-actions-text">
                              <p>
                                <span>01</span>阅读对应资料，找到这个重点。
                                <small>
                                  约 {Math.round(active.dailyMinutes * 0.6)}{" "}
                                  分钟
                                </small>
                              </p>
                              <p>
                                <span>02</span>合上资料，用自己的话解释一遍。
                                <small>
                                  约{" "}
                                  {active.dailyMinutes -
                                    Math.round(active.dailyMinutes * 0.6)}{" "}
                                  分钟
                                </small>
                              </p>
                            </div>
                            <footer>
                              <button
                                className="text-button"
                                onClick={() => source && setReader(source)}
                              >
                                <BookOpen size={14} />
                                阅读资料
                                <ArrowUpRight size={12} />
                              </button>
                              <button
                                className="text-button"
                                onClick={() =>
                                  ask(
                                    `我在完成第 ${index + 1} 天的学习任务：${point.text}。请根据资料先问我一个问题，检查我的理解。`,
                                    source?.materialId,
                                  )
                                }
                              >
                                <MessageCircle size={14} />
                                和小C聊聊
                              </button>
                              <button
                                className="source-link"
                                onClick={() =>
                                  source &&
                                  setReader({
                                    ...source,
                                    body: point.citations
                                      .map((c) => c.quote)
                                      .join("\n\n"),
                                  })
                                }
                              >
                                查看资料依据
                              </button>
                            </footer>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                  <p className="plan-footnote">
                    任务勾选记录你的学习行动，不代表已经掌握。想不明白的地方，再问一次、再试一次。
                  </p>
                </>
              )}
            </>
          ) : null}
        </main>
      </div>
      <aside
        className={
          "assistant-panel" +
          (route.page === "chat" ? " is-full-chat" : "") +
          (chatOpen || route.page === "chat" ? " is-visible" : "")
        }
        aria-label="AI 学习助手"
        hidden={!chatOpen && route.page !== "chat"}
      >
        <button
          className="chat-close icon-button"
          aria-label="收起AI聊天"
          onClick={() => {
            setChatOpen(false);
            if (route.page === "chat") go("dashboard");
          }}
        >
          <X size={18} />
        </button>
        <SlimChat
          space={space.id}
          materials={materials}
          thread={route.thread}
          onThread={(id) =>
            navigate(route.page, space.id, id, route.build, true)
          }
          seed={chatSeed}
        />
      </aside>
      {upload ? (
        <UploadDialog
          api={api}
          space={space.id}
          onClose={() => setUpload(false)}
          onSaved={() => {
            setUpload(false);
            setNotice("资料已准备好。接下来，安排一个学习计划吧。");
            setRevision((v) => v + 1);
            go("materials");
          }}
        />
      ) : null}
      {generate ? (
        <GenerateDialog
          materials={materials}
          root={root}
          onClose={() => setGenerate(false)}
          onCreated={(b) => {
            upsert(b);
            setGenerate(false);
            go("plan", b.id);
          }}
        />
      ) : null}
      {reader ? (
        <Modal title={reader.title} wide onClose={() => setReader(null)}>
          <div className="reader-meta">
            资料版本 {reader.version}
            {reader.coverage
              ? ` · 正在阅读前 ${reader.coverage.usedCharacters.toLocaleString()} 字，原文共 ${reader.coverage.originalCharacters.toLocaleString()} 字`
              : ""}
          </div>
          <div className="reader-body">{reader.body}</div>
          <footer className="reader-footer">
            <button
              className="secondary"
              onClick={() => {
                ask("请帮我解释这份资料的核心概念。", reader.materialId);
                setReader(null);
              }}
            >
              <MessageCircle size={15} />
              有疑问，问小C
              <ArrowRight size={14} />
            </button>
          </footer>
        </Modal>
      ) : null}
    </div>
  );
}
function UploadDialog({
  api,
  space,
  onSaved,
  onClose,
}: {
  api: ReturnType<typeof createStudyApi>;
  space: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"file" | "text">("file"),
    [file, setFile] = useState<File | null>(null),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [drag, setDrag] = useState(false);
  const intent = useRef<{
      id: string;
      file: File | null;
      title: string;
      body: string;
      mode: "file" | "text";
    } | null>(null),
    scope = useRef(new AbortController());
  useEffect(() => {
    const c = new AbortController();
    scope.current = c;
    return () => c.abort();
  }, []);
  function choose(f: File | undefined) {
    if (!f || busy || pending) return;
    setFile(f);
    setTitle(f.name.replace(/\.[^.]+$/, "").slice(0, 120));
    setError("");
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    intent.current ??= { id: crypto.randomUUID(), file, title, body, mode };
    const i = intent.current;
    try {
      if (i.mode === "file") {
        if (!i.file) throw new Error("先选择一个文件。");
        if (/\.pdf$/i.test(i.file.name)) {
          const f = await api.uploadPdf(
            space,
            i.file,
            i.id,
            scope.current.signal,
          );
          if (f.status !== "ready") {
            intent.current = null;
            throw new AuthApiError(
              "invalid_file",
              (
                {
                  no_extractable_text:
                    "没有读到文字。请上传文字版 PDF，或直接粘贴内容。",
                  encrypted_pdf: "这份 PDF 已加密，请先解密。",
                  too_many_pages: "PDF 最多支持 30 页，请按章节拆分。",
                } as Record<string, string>
              )[f.status] ?? "文件未能解析，请换一个文件。",
              422,
            );
          }
        } else {
          if (!/\.(txt|md|markdown)$/i.test(i.file.name))
            throw new AuthApiError(
              "unsupported_file",
              "请使用 PDF、TXT 或 Markdown 文件。",
              422,
            );
          if (i.file.size > 1024 * 1024)
            throw new AuthApiError(
              "payload_too_large",
              "文本文件最多 1 MiB，请按章节拆分。",
              413,
            );
          const text = await i.file.text();
          if (!text.trim())
            throw new AuthApiError("invalid_file", "文件里还没有文字。", 422);
          await api.createMaterial(
            space,
            {
              clientRequestId: i.id,
              title: i.title.trim() || i.file.name.slice(0, 120),
              body: text,
            },
            scope.current.signal,
          );
        }
      } else {
        if (!i.body.trim())
          throw new AuthApiError("invalid_file", "先粘贴一段想学的文字。", 422);
        await api.createMaterial(
          space,
          {
            clientRequestId: i.id,
            title: i.title.trim() || "未命名资料",
            body: i.body,
          },
          scope.current.signal,
        );
      }
      if (!scope.current.signal.aborted) {
        intent.current = null;
        setPending(false);
        onSaved();
      }
    } catch (e) {
      if (!scope.current.signal.aborted) {
        if (definite(e)) {
          intent.current = null;
          setPending(false);
        } else setPending(true);
        setError(errorText(e));
      }
    } finally {
      if (!scope.current.signal.aborted) setBusy(false);
    }
  }
  return (
    <Modal
      title="添加你的学习资料"
      onClose={() => {
        if (!busy && !pending) onClose();
      }}
    >
      <p className="modal-intro">
        从一份讲义、一篇笔记，或一个好奇的问题开始。
      </p>
      <div className="segmented">
        <button
          disabled={busy || pending}
          className={mode === "file" ? "active" : ""}
          onClick={() => setMode("file")}
        >
          上传文件
        </button>
        <button
          disabled={busy || pending}
          className={mode === "text" ? "active" : ""}
          onClick={() => setMode("text")}
        >
          粘贴文字
        </button>
      </div>
      <form onSubmit={save}>
        <fieldset disabled={busy || pending}>
          {mode === "file" ? (
            <label
              className={"dropzone" + (drag ? " dragging" : "")}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                choose(e.dataTransfer.files[0]);
              }}
            >
              <UploadCloud size={32} />
              <strong>{file ? file.name : "把资料拖到这里，或点击选择"}</strong>
              <span>
                {file
                  ? (file.size / 1024).toFixed(0) + " KB"
                  : "PDF、TXT、Markdown"}
              </span>
              <small>PDF 不超过 8 MiB、30 页；文本不超过 1 MiB</small>
              <input
                type="file"
                accept=".pdf,.txt,.md,.markdown"
                aria-label="选择学习资料文件"
                onChange={(e) => choose(e.target.files?.[0])}
              />
            </label>
          ) : (
            <>
              <label>
                资料名称
                <input
                  maxLength={120}
                  required
                  placeholder="给这份资料起个名字"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                正文
                <textarea
                  rows={8}
                  required
                  placeholder="把想学的内容粘贴到这里…"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </label>
            </>
          )}
        </fieldset>
        {error ? <ErrorBox message={error} /> : null}
        {busy ? (
          <p className="loading-row" role="status">
            <LoaderCircle size={16} className="spin" />
            正在保存和读取资料…
          </p>
        ) : null}
        {pending ? (
          <p className="muted">上次上传的结果尚未确认，请先核对同一次上传。</p>
        ) : null}
        <button
          className="primary full"
          disabled={
            busy || (!pending && (mode === "file" ? !file : !body.trim()))
          }
        >
          {busy ? "正在整理…" : pending ? "核对上次上传" : "保存资料"}
          {!busy ? <ArrowRight size={16} /> : null}
        </button>
      </form>
      <p className="modal-footnote">
        文字版 PDF 读取效果更好，扫描图片暂不支持识别。
      </p>
    </Modal>
  );
}
function GenerateDialog({
  materials,
  root,
  onCreated,
  onClose,
}: {
  materials: MaterialSummary[];
  root: string;
  onCreated: (b: Build) => void;
  onClose: () => void;
}) {
  const auth = useAuth(),
    [picked, setPicked] = useState(() =>
      materials.slice(0, 5).map((s) => s.id),
    ),
    [days, setDays] = useState(3),
    [minutes, setMinutes] = useState(30),
    [goal, setGoal] = useState(""),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const intent = useRef<GenerationInput | null>(null),
    scope = useRef(new AbortController());
  useEffect(() => {
    const c = new AbortController();
    scope.current = c;
    return () => c.abort();
  }, []);
  async function generate(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    intent.current ??= {
      clientRequestId: crypto.randomUUID(),
      goal: goal.trim(),
      days,
      dailyMinutes: minutes,
      startDate: today(),
      sources: materials
        .filter((s) => picked.includes(s.id))
        .map((s) => ({ materialId: s.id, version: s.version })),
    };
    try {
      const result = await auth.request<{ build: Build }>(
        root + "/slim-plans",
        { method: "POST", body: intent.current, signal: scope.current.signal },
      );
      if (!scope.current.signal.aborted) {
        intent.current = null;
        setPending(false);
        onCreated(result.build);
      }
    } catch (e) {
      if (!scope.current.signal.aborted) {
        if (definite(e)) {
          intent.current = null;
          setPending(false);
        } else setPending(true);
        setError(errorText(e));
      }
    } finally {
      if (!scope.current.signal.aborted) setBusy(false);
    }
  }
  return (
    <Modal
      title="安排下一段学习"
      onClose={() => {
        if (!busy && !pending) onClose();
      }}
    >
      <p className="modal-intro">不用填很多。告诉小C学什么、留多少时间就好。</p>
      <form onSubmit={generate}>
        <fieldset disabled={busy || pending}>
          <label>
            从这些资料开始 <small>最多 5 份</small>
          </label>
          <div className="generate-sources">
            {materials.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={picked.includes(s.id)}
                  disabled={!picked.includes(s.id) && picked.length >= 5}
                  onChange={(e) =>
                    setPicked((old) =>
                      e.target.checked
                        ? [...old, s.id]
                        : old.filter((id) => id !== s.id),
                    )
                  }
                />
                <FileText size={16} />
                {s.title}
              </label>
            ))}
          </div>
          <div className="form-grid">
            <label>
              计划学几天
              <select
                aria-label="学习天数"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {[3, 5, 7].map((n) => (
                  <option key={n} value={n}>
                    {n} 天
                  </option>
                ))}
              </select>
            </label>
            <label>
              每天留多少时间
              <select
                aria-label="每天学习时间"
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
              >
                {[15, 30, 45, 60].map((n) => (
                  <option key={n} value={n}>
                    {n} 分钟
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            想学到什么？<small>选填</small>
            <textarea
              rows={3}
              maxLength={1000}
              placeholder="例如：理解基础概念，能用自己的话说明白。"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
        </fieldset>
        {error ? <ErrorBox message={error} /> : null}
        <button className="primary full" disabled={busy || !picked.length}>
          {busy ? (
            <LoaderCircle size={16} className="spin" />
          ) : (
            <Sparkles size={16} />
          )}{" "}
          {pending ? "核对上次生成" : "生成我的学习计划"}
          <ArrowRight size={16} />
        </button>
      </form>
      <p className="modal-footnote">
        计划会保存到你的空间。AI
        依据资料整理重点，你可以随时调整节奏。长资料首版读取前部片段，生成后会明确标注。
      </p>
    </Modal>
  );
}
