import {
  useEffect,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  Clock3,
  FileText,
  Layers,
  LoaderCircle,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import {
  createLibraryApi,
  type LibrarySet,
  type LibrarySort,
} from "../library/api";
import { createQuizApi, type Quiz, type AttemptSummary } from "../quizzes/api";
import { studySetPath } from "../routes";
import "./question-bank.css";

type Props = { onNavigate: (path: string) => boolean };
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const failure = (reason: unknown) =>
  reason instanceof Error ? reason.message : "暂时无法读取，请重试。";
function invalid(): never {
  throw new Error("题库记录格式无法确认，请重新读取。");
}
function quizPage(
  value: { items: Quiz[]; nextCursor: string | null },
  setId: string,
) {
  if (
    !value ||
    !Array.isArray(value.items) ||
    (value.nextCursor !== null && !uuid.test(value.nextCursor))
  )
    invalid();
  const ids = new Set<string>();
  for (const quiz of value.items) {
    if (
      !quiz ||
      !uuid.test(quiz.id) ||
      ids.has(quiz.id) ||
      quiz.studySetId !== setId ||
      typeof quiz.title !== "string" ||
      !quiz.title.trim() ||
      !Number.isSafeInteger(quiz.questionCount) ||
      quiz.questionCount < 1 ||
      !Number.isFinite(Date.parse(quiz.createdAt))
    )
      invalid();
    ids.add(quiz.id);
  }
  return value;
}
function submittedPage(value: {
  items: AttemptSummary[];
  nextCursor: string | null;
}) {
  if (
    !value ||
    !Array.isArray(value.items) ||
    (value.nextCursor !== null && !uuid.test(value.nextCursor))
  )
    invalid();
  const items: AttemptSummary[] = [];
  const seen = new Set<string>();
  for (const attempt of value.items) {
    if (
      !attempt ||
      !uuid.test(attempt.id) ||
      seen.has(attempt.id) ||
      !["practice", "exam"].includes(attempt.mode) ||
      !["in_progress", "submitted"].includes(attempt.status) ||
      !Number.isFinite(Date.parse(attempt.createdAt))
    )
      invalid();
    seen.add(attempt.id);
    if (attempt.status !== "submitted") continue;
    if (
      !Number.isSafeInteger(attempt.questionCount) ||
      attempt.questionCount < 1 ||
      !Number.isInteger(attempt.firstCorrect) ||
      !Number.isInteger(attempt.finalCorrect) ||
      attempt.firstCorrect! < 0 ||
      attempt.finalCorrect! < 0 ||
      attempt.firstCorrect! > attempt.questionCount ||
      attempt.finalCorrect! > attempt.questionCount
    )
      invalid();
    items.push(attempt);
  }
  return { items, nextCursor: value.nextCursor };
}

export default function QuestionBank({ onNavigate }: Props) {
  const auth = useAuth();
  return (
    <QuestionBankCatalog
      key={auth.user?.id ?? "anonymous"}
      onNavigate={onNavigate}
    />
  );
}
function QuestionBankCatalog({ onNavigate }: Props) {
  const auth = useAuth(),
    library = useMemo(() => createLibraryApi(auth.request), [auth.request]);
  const [items, setItems] = useState<LibrarySet[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [moreBusy, setMoreBusy] = useState(false),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [query, setQuery] = useState(""),
    [applied, setApplied] = useState(""),
    [sort, setSort] = useState<LibrarySort>("recent"),
    [filter, setFilter] = useState<"all" | "quiz" | "deck">("all"),
    [selected, setSelected] = useState<LibrarySet | null>(null);
  const scope = useRef<AbortController | null>(null),
    moreLock = useRef(false);
  const closeSelected = useCallback(() => setSelected(null), []);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    moreLock.current = false;
    setItems([]);
    setCursor(null);
    setLoading(true);
    setMoreBusy(false);
    setError("");
    void library
      .list({ q: applied, sort, limit: 12 }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) {
          setItems(page.items);
          setCursor(page.nextCursor);
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(failure(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [library, applied, sort, revision]);
  async function more() {
    const controller = scope.current;
    if (!controller || controller.signal.aborted || !cursor || moreLock.current)
      return;
    moreLock.current = true;
    setMoreBusy(true);
    setError("");
    try {
      const page = await library.list(
        { q: applied, sort, limit: 12, cursor },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setItems((old) => [
          ...old,
          ...page.items.filter(
            (item) => !old.some((prior) => prior.id === item.id),
          ),
        ]);
        setCursor(page.nextCursor);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(failure(reason));
    } finally {
      if (!controller.signal.aborted) {
        moreLock.current = false;
        setMoreBusy(false);
      }
    }
  }
  const visible = items.filter(
      (item) =>
        filter === "all" ||
        (filter === "quiz" && item.summary.quizCount > 0) ||
        (filter === "deck" && item.summary.deckCount > 0),
    ),
    quizzes = items.reduce((sum, item) => sum + item.summary.quizCount, 0),
    decks = items.reduce((sum, item) => sum + item.summary.deckCount, 0);
  const featured = items.find((item) => item.summary.quizCount > 0) ?? items[0];
  function search(event: FormEvent) {
    event.preventDefault();
    setApplied(query.trim());
    setRevision((value) => value + 1);
  }
  return (
    <section className="question-bank-page">
      <div className="question-bank-hero">
        <div>
          <span className="question-bank-hero-icon">
            <Layers size={28} />
          </span>
          <h1>
            从自己的资料，
            <br />
            开始练习。
          </h1>
          <p>
            按学习集找回已经保存的测验与闪卡，继续作答，或回看提交过的结果。
          </p>
          <button
            className="btn btn-black"
            onClick={() => onNavigate("/platform/studysets")}
          >
            打开学习集
            <ArrowRight size={16} />
          </button>
        </div>
        <div className="question-bank-paper">
          <header>
            <BookOpen size={17} />
            你的学习内容
          </header>
          {loading ? (
            <div className="question-bank-hero-status" role="status">
              <LoaderCircle size={25} />
              <span>正在整理题库目录…</span>
            </div>
          ) : error && !items.length ? (
            <div className="question-bank-hero-status">
              <BookOpen size={36} />
              <span>目录暂时未能读取。</span>
            </div>
          ) : (
            <>
              <div className="question-bank-paper-mark">
                <ClipboardCheck size={35} />
              </div>
              <h2>
                每一次练习，
                <br />
                都回到自己的知识。
              </h2>
              <div className="question-bank-actual-counts">
                <span>
                  <strong>{quizzes}</strong> 套测验
                </span>
                <i />
                <span>
                  <strong>{decks}</strong> 组闪卡
                </span>
              </div>
              <p>以上来自当前已加载的 {items.length} 个学习集。</p>
              {featured ? (
                <button
                  className="question-bank-featured"
                  onClick={() => setSelected(featured)}
                >
                  <FileText size={15} />
                  <span>{featured.title}</span>
                  <ArrowRight size={15} />
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
      <div className="question-bank-section-heading">
        <div>
          <h2>选择你的学习集</h2>
          <p>
            {loading
              ? "正在读取…"
              : `已加载 ${items.length} 个学习集${cursor ? "，可继续加载更多" : ""}`}
          </p>
        </div>
        <button
          className="icon-button"
          aria-label="刷新题库目录"
          disabled={loading || moreBusy}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RotateCcw size={17} />
        </button>
      </div>
      <div className="question-bank-toolbar">
        <div role="group" aria-label="题库内容筛选">
          {(
            [
              ["all", "全部"],
              ["quiz", "含测验"],
              ["deck", "含闪卡"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <form onSubmit={search}>
          <Search size={16} />
          <input
            aria-label="搜索题库学习集"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索学习集…"
          />
          <button aria-label="搜索题库" disabled={loading}>
            <ArrowRight size={17} />
          </button>
        </form>
        <label>
          <select
            aria-label="题库目录排序"
            value={sort}
            disabled={loading || moreBusy}
            onChange={(event) => setSort(event.target.value as LibrarySort)}
          >
            <option value="recent">最近活动</option>
            <option value="title">名称排序</option>
            <option value="created">最近创建</option>
          </select>
          <ChevronDown size={13} />
        </label>
      </div>
      {filter !== "all" ? (
        <p className="question-bank-scope-note">
          内容筛选针对当前已加载的学习集
          {cursor ? "；继续加载可查看其余匹配内容" : ""}。
        </p>
      ) : null}
      {error ? (
        <div className="question-bank-error" role="alert">
          <p>{error}</p>
          <button
            className="btn"
            onClick={() => setRevision((value) => value + 1)}
          >
            重新读取目录
          </button>
        </div>
      ) : null}
      {loading ? (
        <p className="question-bank-loading" role="status">
          <LoaderCircle size={18} />
          正在读取学习集…
        </p>
      ) : (
        <div className="question-bank-grid">
          {visible.map((item, index) => (
            <button
              className={`question-bank-set tone-${index % 3}`}
              key={item.id}
              onClick={() => setSelected(item)}
            >
              <header>
                <span>
                  <BookOpen size={26} />
                </span>
                <h3>{item.title}</h3>
                <ArrowRight size={18} />
              </header>
              <p>{item.summary.materialCount} 份学习资料</p>
              <footer>
                <span>
                  <ClipboardCheck size={15} />
                  {item.summary.quizCount} 套测验
                </span>
                <span>
                  <Layers size={15} />
                  {item.summary.deckCount} 组闪卡
                </span>
              </footer>
            </button>
          ))}
        </div>
      )}
      {!loading && !error && !visible.length ? (
        <div className="question-bank-empty">
          <BookOpen size={32} />
          <h2>
            {applied
              ? "没有找到匹配的学习集"
              : filter === "all"
                ? "先建立自己的学习集"
                : "已加载的学习集中没有匹配内容"}
          </h2>
          <p>
            {applied
              ? "换个名称继续查找。"
              : filter === "all"
                ? "添加资料并保存测验后，就能从这里找回。"
                : cursor
                  ? "可以继续加载其余学习集，或切换内容筛选。"
                  : "选择其他内容类型，或回到学习集准备一次新的练习。"}
          </p>
          {applied || filter !== "all" ? (
            <button
              className="btn"
              onClick={() => {
                setFilter("all");
                setQuery("");
                setApplied("");
              }}
            >
              清除筛选
            </button>
          ) : (
            <button
              className="btn btn-black"
              onClick={() => onNavigate("/platform/studysets")}
            >
              打开学习集
              <ArrowRight size={15} />
            </button>
          )}
        </div>
      ) : null}
      {cursor ? (
        <button
          className="btn question-bank-load-more"
          disabled={moreBusy || loading}
          onClick={() => void more()}
        >
          {moreBusy ? "正在加载…" : "加载更多学习集"}
        </button>
      ) : null}
      {selected
        ? createPortal(
            <BankDialog
              key={selected.id}
              item={selected}
              onClose={closeSelected}
              onNavigate={onNavigate}
            />,
            document.body,
          )
        : null}
    </section>
  );
}

function BankDialog({
  item,
  onClose,
  onNavigate,
}: {
  item: LibrarySet;
  onClose: () => void;
  onNavigate: (path: string) => boolean;
}) {
  const auth = useAuth(),
    scope = useRef(new AbortController()),
    api = useMemo(
      () => createQuizApi(auth.request, item.id, () => scope.current.signal),
      [auth.request, item.id],
    ),
    library = useMemo(() => createLibraryApi(auth.request), [auth.request]);
  const [current, setCurrent] = useState<LibrarySet | null>(null),
    [quizzes, setQuizzes] = useState<Quiz[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [moreBusy, setMoreBusy] = useState(false),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [query, setQuery] = useState("");
  const heading = useId(),
    dialog = useRef<HTMLElement>(null),
    close = useRef<HTMLButtonElement>(null),
    moreLock = useRef(false);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null,
      workspace =
        document.querySelector<HTMLElement>(".cloud-app") ??
        document.getElementById("root"),
      wasInert = workspace?.inert ?? false,
      previousOverflow = document.body.style.overflow;
    if (workspace) workspace.inert = true;
    document.body.style.overflow = "hidden";
    close.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      if (event.key === "Tab") {
        const controls = [
          ...(dialog.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
          ) ?? []),
        ].filter((element) => element.getClientRects().length > 0);
        const first = controls[0],
          last = controls.at(-1);
        if (!first || !last) return;
        if (!dialog.current?.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (workspace?.isConnected) workspace.inert = wasInert;
      document.body.style.overflow = previousOverflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [onClose]);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    moreLock.current = false;
    setMoreBusy(false);
    setLoading(true);
    setError("");
    setQuizzes([]);
    setCurrent(null);
    setCursor(null);
    void Promise.all([library.get(item.id, controller.signal), api.list()])
      .then(([set, page]) => {
        const checked = quizPage(page, item.id);
        if (!controller.signal.aborted) {
          setCurrent(set);
          setQuizzes(checked.items);
          setCursor(checked.nextCursor);
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(failure(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, library, item.id, revision]);
  useEffect(() => {
    if (auth.status === "authenticated") close.current?.focus();
  }, [auth.status]);
  const shown = quizzes.filter((quiz) =>
    quiz.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  async function more() {
    if (!cursor || moreLock.current || scope.current.signal.aborted) return;
    const signal = scope.current.signal;
    moreLock.current = true;
    setMoreBusy(true);
    setError("");
    try {
      const page = quizPage(await api.list(cursor), item.id);
      if (!signal.aborted) {
        setQuizzes((old) => [
          ...old,
          ...page.items.filter(
            (quiz) => !old.some((prior) => prior.id === quiz.id),
          ),
        ]);
        setCursor(page.nextCursor);
      }
    } catch (reason) {
      if (!signal.aborted) setError(failure(reason));
    } finally {
      if (!signal.aborted) {
        moreLock.current = false;
        setMoreBusy(false);
      }
    }
  }
  function open(path: string) {
    if (onNavigate(path)) onClose();
  }
  return (
    <div
      className="question-bank-dialog-backdrop"
      hidden={auth.status !== "authenticated"}
      inert={auth.status !== "authenticated"}
      aria-hidden={auth.status !== "authenticated"}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialog}
        className="question-bank-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
      >
        <header className="question-bank-dialog-heading">
          <span>
            <BookOpen size={26} />
          </span>
          <div>
            <small>我的题库</small>
            <h2 id={heading}>{item.title}</h2>
          </div>
          <button
            ref={close}
            className="icon-button"
            aria-label="关闭题库详情"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        {loading ? (
          <p className="question-bank-loading" role="status">
            <LoaderCircle size={18} />
            正在读取已保存测验…
          </p>
        ) : null}
        {error ? (
          <div className="question-bank-error" role="alert">
            <p>{error}</p>
            <button
              className="btn"
              onClick={() => setRevision((value) => value + 1)}
            >
              重新读取
            </button>
          </div>
        ) : null}
        {current && !loading ? (
          <>
            <div className="question-bank-dialog-summary">
              <span>
                <ClipboardCheck size={17} />
                {current.summary.quizCount} 套测验
              </span>
              <span>
                <Layers size={17} />
                {current.summary.deckCount} 组闪卡
              </span>
              <button
                className="question-bank-text-button"
                onClick={() => open(studySetPath(item.id) + "/flashcards")}
              >
                打开闪卡
                <ArrowRight size={13} />
              </button>
            </div>
            <label className="question-bank-dialog-search">
              <Search size={16} />
              <input
                aria-label="查找已保存测验"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="查找已保存测验…"
              />
            </label>
            <p className="question-bank-scope-note">
              已加载 {quizzes.length} 套测验
              {cursor ? "，可继续加载其余测验" : ""}
              。作答记录仅展示已经提交的结果。
            </p>
            <div className="question-bank-quizzes">
              {shown.map((quiz) => (
                <QuizRow key={quiz.id} quiz={quiz} onNavigate={open} />
              ))}
            </div>
            {!shown.length && !error ? (
              <div className="question-bank-dialog-empty">
                <ClipboardCheck size={28} />
                <h3>
                  {query
                    ? cursor
                      ? "已加载测验中暂无匹配"
                      : "没有匹配的测验"
                    : "还没有已保存的测验"}
                </h3>
                <p>
                  {query
                    ? "换个关键词，或继续加载。"
                    : "回到学习集，使用自己的资料创建一次练习。"}
                </p>
                <button
                  className="btn"
                  onClick={() => open(studySetPath(item.id) + "/practice")}
                >
                  {query ? "打开测验目录" : "进入学习集创建测验"}
                  <ArrowRight size={14} />
                </button>
              </div>
            ) : null}
            {cursor ? (
              <button
                className="btn question-bank-load-more"
                disabled={moreBusy}
                onClick={() => void more()}
              >
                {moreBusy ? "正在加载…" : "加载更多测验"}
              </button>
            ) : null}
          </>
        ) : null}
        <footer className="question-bank-dialog-footer">
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button
            className="btn btn-black"
            onClick={() => open(studySetPath(item.id))}
          >
            打开学习集
            <ArrowRight size={15} />
          </button>
        </footer>
      </section>
    </div>
  );
}

function QuizRow({
  quiz,
  onNavigate,
}: {
  quiz: Quiz;
  onNavigate: (path: string) => void;
}) {
  const auth = useAuth(),
    scope = useRef(new AbortController()),
    api = useMemo(
      () =>
        createQuizApi(
          auth.request,
          quiz.studySetId,
          () => scope.current.signal,
        ),
      [auth.request, quiz.studySetId],
    );
  const [open, setOpen] = useState(false),
    [loaded, setLoaded] = useState(false),
    [items, setItems] = useState<AttemptSummary[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false),
    cursors = useRef(new Set<string>()),
    historyId = useId();
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);
  async function history(more = false) {
    if (lock.current || scope.current.signal.aborted || (more && !cursor))
      return;
    const signal = scope.current.signal,
      next = more ? cursor : null;
    lock.current = true;
    setLoading(true);
    setError("");
    try {
      const page = submittedPage(await api.history(quiz.id, next ?? undefined));
      if (next && cursors.current.has(next))
        throw new Error("作答分页未能继续，请重新读取。");
      if (!signal.aborted) {
        if (more) {
          cursors.current.add(next!);
          setItems((old) => [
            ...old,
            ...page.items.filter(
              (item) => !old.some((prior) => prior.id === item.id),
            ),
          ]);
        } else {
          cursors.current.clear();
          setItems(page.items);
        }
        setCursor(page.nextCursor);
        setLoaded(true);
      }
    } catch (reason) {
      if (!signal.aborted) setError(failure(reason));
    } finally {
      if (!signal.aborted) {
        lock.current = false;
        setLoading(false);
      }
    }
  }
  return (
    <article className="question-bank-quiz">
      <div className="question-bank-quiz-heading">
        <span>
          <ClipboardCheck size={19} />
        </span>
        <div>
          <h3>{quiz.title}</h3>
          <p>
            {quiz.questionCount} 道题 ·{" "}
            {new Date(quiz.createdAt).toLocaleDateString("zh-CN")} 创建
          </p>
        </div>
        <button
          className="btn btn-black"
          onClick={() =>
            onNavigate(
              studySetPath(quiz.studySetId) + "/practice?quizId=" + quiz.id,
            )
          }
        >
          打开测验
          <ArrowRight size={14} />
        </button>
      </div>
      <button
        className="question-bank-history-toggle"
        aria-expanded={open}
        aria-controls={historyId}
        onClick={() => {
          setOpen((value) => !value);
          if (!open && !loaded) void history();
        }}
      >
        <Clock3 size={13} />
        {open ? "收起作答记录" : "查看已提交作答"}
        <ChevronDown size={13} />
      </button>
      {open ? (
        <section
          className="question-bank-history"
          id={historyId}
          aria-label={quiz.title + "的已提交作答"}
        >
          {loading ? <p role="status">正在读取提交记录…</p> : null}
          {error ? (
            <div className="question-bank-error" role="alert">
              <p>{error}</p>
              <button
                className="question-bank-text-button"
                disabled={loading}
                onClick={() => void history()}
              >
                重新读取作答记录
              </button>
            </div>
          ) : null}
          {[...items]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((attempt) => (
              <div className="question-bank-attempt" key={attempt.id}>
                <div>
                  <span>
                    {attempt.mode === "exam" ? "考试" : "练习"} · 已提交
                  </span>
                  <p>
                    {new Date(attempt.createdAt).toLocaleString("zh-CN")} 创建
                  </p>
                </div>
                <dl>
                  <div>
                    <dt>首次答对</dt>
                    <dd>
                      {attempt.firstCorrect} / {attempt.questionCount}
                    </dd>
                  </div>
                  <div>
                    <dt>最终答对</dt>
                    <dd>
                      {attempt.finalCorrect} / {attempt.questionCount}
                    </dd>
                  </div>
                </dl>
                <button
                  className="question-bank-text-button"
                  onClick={() =>
                    onNavigate(
                      studySetPath(quiz.studySetId) +
                        "/practice?quizId=" +
                        quiz.id +
                        "&attemptId=" +
                        attempt.id,
                    )
                  }
                >
                  查看复盘
                  <ArrowRight size={12} />
                </button>
              </div>
            ))}
          {loaded && !loading && !error && !items.length ? (
            <p className="question-bank-history-empty">
              {cursor
                ? "已加载记录中暂无已提交作答，可继续加载。"
                : "还没有已提交作答。"}
            </p>
          ) : null}
          {cursor ? (
            <button
              className="question-bank-text-button"
              disabled={loading}
              onClick={() => void history(true)}
            >
              加载更多作答记录
            </button>
          ) : null}
          {items.length ? (
            <p className="question-bank-scope-note">
              按作答创建时间展示已加载的提交结果；首次错误与最终成绩分别保留。
            </p>
          ) : null}
        </section>
      ) : null}
    </article>
  );
}
