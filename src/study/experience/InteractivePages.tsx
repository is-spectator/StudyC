import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Clock3,
  Edit3,
  FileText,
  Grid2X2,
  Layers,
  List,
  LoaderCircle,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Puzzle,
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import { createStudyApi, type MaterialSummary } from "../api";
import { createLibraryApi, type LibrarySet } from "../library/api";
import { createFlashcardsApi, type Deck } from "../flashcards/api";
import ChatPanel from "../chat/ChatPanel";
import { useDraftGuard } from "../organization/useDraftGuard";
import { useOrganization } from "../organization/useOrganization";
import OrganizationStatus from "../organization/OrganizationStatus";
import MiniAppBuilder from "./MiniAppBuilder";
import { createMiniAppApi } from "./mini-app-api";
import { studySetPath } from "../routes";
import {
  createExperienceApi,
  type Experience,
  type ExperienceInput,
} from "./api";
import "./interactive-pages.css";

type Kind = "tutor" | "plugin" | "game" | "app";
type Props = {
  kind: Kind;
  studySetId?: string;
  materials: MaterialSummary[];
  path: string;
  onNavigate: (path: string) => boolean;
};
type Api = ReturnType<typeof createExperienceApi>;
type Pair = { term: string; definition: string };
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const message = (error: unknown) =>
  error instanceof Error ? error.message : "暂时未能完成，请重试。";
const modes = {
  guided: "引导式学习",
  quiz: "提问与检查",
  explain: "解释与举例",
};
const modeInstructions = {
  guided:
    "每次先提出一个具体问题，根据我的回答逐步引导，不要一次讲完所有内容。",
  quiz: "一次只问一道与资料有关的问题，等我回答后再反馈原因并提出下一题。",
  explain: "用清楚的步骤和具体例子解释资料，最后请我用自己的话复述。",
};
const meta = {
  tutor: {
    title: "辅导我",
    subtitle: "选择自己的资料，和小C一步步把问题想明白。",
    create: "新会话",
    image: "pictogram-tutor-me.svg",
    empty: "还没有辅导会话",
  },
  plugin: {
    title: "教学插件",
    subtitle: "保存你希望小C如何提问、解释和回应。",
    create: "创建插件",
    image: "pictogram-chat.svg",
    empty: "还没有保存的教学插件",
  },
  game: {
    title: "把知识，配成一对",
    subtitle: "用已有闪卡或自己编写的内容，做一次知识配对。",
    create: "创建游戏",
    image: "pictogram-arcade.svg",
    empty: "还没有配对游戏",
  },
  app: {
    title: "Mini Apps",
    subtitle: "把常用的学习工具放到一起，留住自己的使用方式。",
    create: "创建 Mini App",
    image: "pictogram-read.svg",
    empty: "还没有自己的 Mini App",
  },
};
const templates = [
  {
    id: "flashcards",
    title: "闪卡复习",
    text: "翻面、自评，再安排一次复习。",
    image: "pictogram-flashcards.svg",
    tone: "lime",
  },
  {
    id: "quiz",
    title: "知识检查",
    text: "打开真实测验，检查自己的理解。",
    image: "pictogram-quizzes.svg",
    tone: "yellow",
  },
  {
    id: "notes",
    title: "资料笔记",
    text: "回到学习资料，继续阅读与整理。",
    image: "pictogram-read.svg",
    tone: "purple",
  },
  {
    id: "timer",
    title: "专注计时",
    text: "给这一段学习留出安静的时间。",
    image: "pictogram-tutor-me.svg",
    tone: "teal",
  },
] as const;
const appInfo = (id: string) => templates.find((item) => item.id === id);
function appDescription(raw: string): {
  request: string;
  theme: string;
  font: string;
  mode?: "ai" | "template";
} {
  try {
    const value = JSON.parse(raw);
    if (
      value &&
      typeof value === "object" &&
      typeof value.request === "string" &&
      ["cream", "teal", "purple"].includes(value.theme) &&
      ["sans", "serif"].includes(value.font)
    )
      return { request:value.request,theme:value.theme,font:value.font,...(value.mode === "ai" || value.mode === "template" ? {mode:value.mode} : {}) };
  } catch {}
  return { request: raw, theme: "cream", font: "sans" };
}
function tutorPrompt(data: Record<string, any>) {
  const mode = data.mode as keyof typeof modeInstructions;
  return `请作为我的学习辅导老师。教学方式：${modes[mode]}。${modeInstructions[mode]}\n\n学习目标：${data.goal}${data.notes ? "\n\n教学要求：" + data.notes : ""}\n\n请依据我选择的资料开始；资料不足时请明确说明。`;
}
function recordRoot(path: string) {
  return path
    .split("?")[0]!
    .replace(/\/create\/?$/, "")
    .replace(/\/$/, "");
}

export default function InteractivePages(props: Props) {
  const auth = useAuth();
  return (
    <InteractiveWorkspace
      key={`${auth.user?.id}:${props.kind}:${props.studySetId ?? "global"}`}
      {...props}
    />
  );
}
function InteractiveWorkspace({
  kind,
  studySetId,
  materials,
  path,
  onNavigate,
}: Props) {
  const auth = useAuth(),
    api = useMemo(() => createExperienceApi(auth.request), [auth.request]);
  const params = new URLSearchParams(path.split("?")[1]),
    itemId = params.get("item"),
    view =
      params.get("view") ??
      (path.split("?")[0]?.endsWith("/create") ? "create" : "");
  const base = recordRoot(path),
    invalid =
      [...params.keys()].some((key) => params.getAll(key).length > 1) ||
      (!!itemId && !uuid.test(itemId)) ||
      !["", "create", "edit", "run", ...(kind === "app" ? ["build", "app"] : [])].includes(view) ||
      (["edit", "run", "build", "app"].includes(view) && !itemId);
  const [items, setItems] = useState<Experience[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [record, setRecord] = useState<Experience | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [moreBusy, setMoreBusy] = useState(false);
  const [query, setQuery] = useState(""),
    [layout, setLayout] = useState<"grid" | "list">("grid"),
    [tab, setTab] = useState(
      params.get("tab") === "mine"
        ? "mine"
        : kind === "app" || kind === "game"
          ? "templates"
          : "mine",
    );
  const requestScope = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    requestScope.current = controller;
    setError("");
    if (invalid) {
      setLoading(false);
      setError("这个学习工具地址无效，请从列表重新打开。");
      return () => controller.abort();
    }
    if (view === "create") {
      setLoading(false);
      return () => controller.abort();
    }
    setLoading(true);
    void (
      itemId
        ? api.get(itemId, controller.signal).then((value) => {
            if (
              value.kind !== kind ||
              (studySetId && value.studySetId !== studySetId)
            )
              throw new Error("没有找到这项学习记录。");
            if (!controller.signal.aborted) setRecord(value);
          })
        : api
            .list(
              { kind, ...(studySetId ? { studySetId } : {}) },
              controller.signal,
            )
            .then((page) => {
              if (!controller.signal.aborted) {
                setItems(page.items);
                setCursor(page.nextCursor);
              }
            })
    )
      .catch((reason) => {
        if (!controller.signal.aborted) setError(message(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, kind, studySetId, itemId, view === "create", invalid, revision]);
  const current = record?.id === itemId ? record : null;
  const visible = items.filter((item) =>
    item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  function navigate(next: string) {
    return onNavigate(next);
  }
  const create = (template?: string) =>
    navigate(
      base +
        "?view=create" +
        (template ? "&template=" + encodeURIComponent(template) : ""),
    );
  async function more() {
    const controller = requestScope.current;
    if (!cursor || !controller || controller.signal.aborted || moreBusy) return;
    setMoreBusy(true);
    setError("");
    try {
      const page = await api.list(
        { kind, ...(studySetId ? { studySetId } : {}), cursor },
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
      if (!controller.signal.aborted) setError(message(reason));
    } finally {
      if (!controller.signal.aborted) setMoreBusy(false);
    }
  }
  if (
    (view === "create" && !invalid) ||
    (view === "edit" && current && !error)
  ) {
    if (kind === "app" && view === "create" && !params.get("template") && !["ai", "template"].includes(params.get("mode") ?? "")) {
      return <section className="interactive-pages is-app"><header className="interactive-heading"><span className="interactive-heading-art"><img src="/assets/studyc/pictogram-read.svg" alt=""/></span><div><h1>创建 Mini App</h1><p>从自己的学习想法开始，选择适合的方式。</p></div><button className="btn" onClick={()=>navigate(base)}>返回应用库</button></header><div className="mini-app-create-choice"><button onClick={()=>navigate(base+"?view=create&mode=ai")}><img src="/assets/studyc/pictogram-chat.svg" alt=""/><h2>用 AI 生成</h2><p>描述学习目标，选择真实资料，生成可以运行和继续修改的学习应用。</p><span><Sparkles size={16}/>创建自己的应用<ArrowRight size={16}/></span></button><button onClick={()=>navigate(base+"?view=create&mode=template")}><img src="/assets/studyc/pictogram-read.svg" alt=""/><h2>使用模板</h2><p>把闪卡、测验、资料和专注计时等已有工具保存为自己的入口。</p><span><Grid2X2 size={16}/>选择一个模板<ArrowRight size={16}/></span></button></div></section>;
    }
    return (
      <ConfigurationForm
        key={
          current?.id ??
          `new:${kind}:${params.get("template") ?? ""}:${params.get("plugin") ?? ""}:${params.get("mode") ?? ""}`
        }
        kind={kind}
        studySetId={studySetId}
        materials={materials}
        record={view === "edit" ? current : null}
        initialTemplate={params.get("template")}
        initialPlugin={params.get("plugin")}
        appMode={params.get("mode") === "ai" ? "ai" : "template"}
        api={api}
        onCancel={() => navigate(current ? base + "?item=" + current.id : base)}
        onSaved={(value) => {
          setRecord(value);
          navigate(base + "?item=" + value.id + (kind === "app" && params.get("mode") === "ai" ? "&view=build" : ""));
        }}
      />
    );
  }
  if (kind === "app" && current && !loading && !error && ["build", "app"].includes(view)) {
    return <MiniAppBuilder record={current} materials={materials} path={path} onNavigate={navigate}/>;
  }
  return (
    <section className={`interactive-pages is-${kind}`}>
      {current ? (
        <header className="interactive-detail-bar">
          <button
            className="interactive-return"
            onClick={() => navigate(base + "?tab=mine")}
          >
            <ArrowLeft size={16} />
            {meta[kind].title}
          </button>
          <span />
          {view === "run" ? (
            <button
              className="btn"
              onClick={() => navigate(base + "?item=" + current.id)}
            >
              <Settings2 size={15} />
              查看配置
            </button>
          ) : (
            <button
              className="btn"
              onClick={() =>
                navigate(base + "?item=" + current.id + "&view=edit")
              }
            >
              <Edit3 size={15} />
              编辑配置
            </button>
          )}
        </header>
      ) : (
        <header className="interactive-heading">
          <span className="interactive-heading-art">
            <img src={"/assets/studyc/" + meta[kind].image} alt="" />
          </span>
          <div>
            <h1>{meta[kind].title}</h1>
            <p>{meta[kind].subtitle}</p>
          </div>
          <button
            className="btn btn-black"
            onClick={() => create()}
            disabled={loading}
          >
            <Plus size={17} />
            {meta[kind].create}
          </button>
        </header>
      )}
      {loading ? (
        <p className="interactive-loading" role="status">
          <LoaderCircle size={18} />
          正在读取学习记录…
        </p>
      ) : null}
      {error ? (
        <div className="interactive-error" role="alert">
          <p>{error}</p>
          <button
            className="btn"
            onClick={() => setRevision((value) => value + 1)}
          >
            重新读取
          </button>
          {invalid ? (
            <button className="btn" onClick={() => navigate(base)}>
              返回列表
            </button>
          ) : null}
        </div>
      ) : null}
      {current && !loading && !error ? (
        <>
          {kind === "tutor" ? (
            <TutorWorkspace
              key={current.id}
              record={current}
              api={api}
              materials={materials}
              onSaved={setRecord}
              onNavigate={navigate}
            />
          ) : null}
          {kind === "plugin" ? (
            <PluginDetail
              record={current}
              studySetId={studySetId}
              onNavigate={navigate}
            />
          ) : null}
          {kind === "game" ? (
            view === "run" ? (
              <MatchGame
                key={current.id + ":" + current.version}
                pairs={current.data.pairs as Pair[]}
                title={current.title}
              />
            ) : (
              <>
                <div className="interactive-object-intro">
                  <img src="/assets/studyc/pictogram-arcade.svg" alt="" />
                  <div>
                    <small>知识配对</small>
                    <h1>{current.title}</h1>
                    <p>
                      {current.data.pairs.length} 对内容，来自你保存的配对快照。
                    </p>
                  </div>
                  <button
                    className="btn btn-black"
                    onClick={() =>
                      navigate(base + "?item=" + current.id + "&view=run")
                    }
                  >
                    <Play size={16} />
                    开始游戏
                  </button>
                </div>
                <div className="interactive-pair-preview">
                  {(current.data.pairs as Pair[])
                    .slice(0, 8)
                    .map((pair, index) => (
                      <div key={index}>
                        <strong>{pair.term}</strong>
                        <ChevronRight size={15} />
                        <p>{pair.definition}</p>
                      </div>
                    ))}
                </div>
                {current.data.pairs.length > 8 ? (
                  <p className="interactive-footnote">
                    这里只预览前 8 对，游戏会使用全部{" "}
                    {current.data.pairs.length} 对内容。
                  </p>
                ) : null}
                <SourceSnapshots record={current} />
              </>
            )
          ) : null}
          {kind === "app" ? (
            <AppDetail
              record={current}
              running={view === "run"}
              onRun={() => navigate(base + "?item=" + current.id + "&view=run")}
              onNavigate={navigate}
              onBuild={() => navigate(base + "?item=" + current.id + "&view=build")}
            />
          ) : null}
        </>
      ) : null}
      {!itemId && !loading && !invalid ? (
        <>
          <div className="interactive-catalog-tools">
            <div className="interactive-catalog-tabs" aria-label="工具目录">
              {kind === "app" || kind === "game" ? (
                <button
                  aria-pressed={tab === "templates"}
                  onClick={() => setTab("templates")}
                >
                  模板库
                </button>
              ) : null}
              <button
                aria-pressed={tab === "mine"}
                onClick={() => setTab("mine")}
              >
                {kind === "app"
                  ? "我的 Mini Apps"
                  : kind === "game"
                    ? "我的游戏"
                    : kind === "plugin"
                      ? "我的插件"
                      : "我的会话"}
              </button>
            </div>
            <div className="interactive-catalog-search">
              <Search size={16} />
              <input
                aria-label={`搜索${meta[kind].title}`}
                placeholder="搜索…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="interactive-view-switch">
              <button
                aria-label="网格视图"
                aria-pressed={layout === "grid"}
                onClick={() => setLayout("grid")}
              >
                <Grid2X2 size={17} />
              </button>
              <button
                aria-label="列表视图"
                aria-pressed={layout === "list"}
                onClick={() => setLayout("list")}
              >
                <List size={17} />
              </button>
            </div>
          </div>
          {tab === "templates" && (kind === "app" || kind === "game") ? (
            <div className="interactive-template-gallery">
              {kind === "game" ? (
                <button
                  className="interactive-template-card tone-purple"
                  onClick={() => create()}
                >
                  <div>
                    <img
                      src="/assets/studyc/game-match.png"
                      alt="知识配对游戏界面参考"
                    />
                  </div>
                  <h2>知识配对</h2>
                  <p>从已有闪卡开始，或写下自己的概念与解释。</p>
                  <span>
                    创建配对游戏
                    <ArrowRight size={15} />
                  </span>
                </button>
              ) : (
                templates
                  .filter((template) =>
                    `${template.title} ${template.text}`.includes(query.trim()),
                  )
                  .map((template) => (
                    <button
                      className={`interactive-template-card tone-${template.tone}`}
                      key={template.id}
                      onClick={() => create(template.id)}
                    >
                      <div>
                        <img src={"/assets/studyc/" + template.image} alt="" />
                      </div>
                      <h2>{template.title}</h2>
                      <p>{template.text}</p>
                      <span>
                        使用这个模板
                        <ArrowRight size={15} />
                      </span>
                    </button>
                  ))
              )}
            </div>
          ) : (
            <>
              <div className={`interactive-records is-${layout}`}>
                {visible.map((item) => (
                  <button
                    className="interactive-record-card"
                    key={item.id}
                    onClick={() => navigate(base + "?item=" + item.id + (kind === "app" && appDescription(item.data.description).mode === "ai" ? "&view=build" : ""))}
                  >
                    <div className="interactive-record-cover">
                      <img src={"/assets/studyc/" + meta[kind].image} alt="" />
                      {kind === "game" ? (
                        <span>{item.data.pairs.length} 对</span>
                      ) : kind === "plugin" ? (
                        <span>{item.data.enabled ? "已启用" : "已停用"}</span>
                      ) : kind === "app" ? (
                        <span>
                          {appDescription(item.data.description).mode === "ai" ? "AI 学习应用" : appInfo(item.data.template)?.title ?? "学习工具"}
                        </span>
                      ) : (
                        <span>
                          {modes[item.data.mode as keyof typeof modes]}
                        </span>
                      )}
                    </div>
                    <div>
                      <h2>{item.title}</h2>
                      <p>
                        {kind === "tutor"
                          ? item.data.goal
                          : kind === "plugin"
                            ? item.data.instructions
                            : kind === "app"
                              ? appDescription(item.data.description).request
                              : "打开游戏，配对自己保存的知识。"}
                      </p>
                      <small>
                        {new Intl.DateTimeFormat("zh-CN", {
                          month: "short",
                          day: "numeric",
                        }).format(new Date(item.updatedAt))}{" "}
                        更新
                      </small>
                    </div>
                    <ArrowRight size={16} />
                  </button>
                ))}
              </div>
              {!visible.length && !error ? (
                <div className="interactive-empty">
                  <img src="/assets/studyc/xiaoc-perched.svg" alt="" />
                  <h2>{query ? "没有找到匹配的记录" : meta[kind].empty}</h2>
                  <p>
                    {query
                      ? "换个关键词继续查找。"
                      : kind === "tutor"
                        ? "从自己的资料开始，留下一次有目标的对话。"
                        : "选择一个模板，或保存自己的第一份配置。"}
                  </p>
                  <button className="btn btn-black" onClick={() => create()}>
                    <Plus size={16} />
                    {meta[kind].create}
                  </button>
                </div>
              ) : null}
              {cursor ? (
                <button
                  className="btn interactive-load-more"
                  disabled={moreBusy}
                  onClick={() => void more()}
                >
                  {moreBusy ? "正在加载…" : "加载更多"}
                </button>
              ) : null}
              {query && cursor ? (
                <p className="interactive-footnote">
                  正在已加载记录中搜索，继续加载可查看其余记录。
                </p>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </section>
  );
}

function StudySetPicker({
  value,
  onChange,
  disabled,
  optional = false,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  optional?: boolean;
}) {
  const auth = useAuth(),
    library = useMemo(() => createLibraryApi(auth.request), [auth.request]);
  const [items, setItems] = useState<LibrarySet[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    setLoading(true);
    setError("");
    void Promise.all([
      library.list({ limit: 50 }, controller.signal),
      value ? library.get(value, controller.signal) : Promise.resolve(null),
    ])
      .then(([page, chosen]) => {
        if (!controller.signal.aborted) {
          setItems(
            chosen && !page.items.some((item) => item.id === chosen.id)
              ? [chosen, ...page.items]
              : page.items,
          );
          setCursor(page.nextCursor);
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(message(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [library, revision]);
  async function more() {
    const controller = scope.current;
    if (!cursor || !controller || controller.signal.aborted || loading) return;
    setLoading(true);
    try {
      const page = await library.list({ limit: 50, cursor }, controller.signal);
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
      if (!controller.signal.aborted) setError(message(reason));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return (
    <div className="interactive-set-picker">
      <label>
        学习集
        <select
          className="field"
          aria-label="选择学习集"
          value={value}
          disabled={disabled || loading || !!error}
          required={!optional}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">
            {optional ? "运行学习工具时再选择" : "请选择学习集"}
          </option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      </label>
      {loading ? <p role="status">正在读取学习集…</p> : null}
      {error ? (
        <p role="alert">
          {error}
          <button
            type="button"
            className="interactive-text-button"
            onClick={() => setRevision((value) => value + 1)}
          >
            重新读取
          </button>
        </p>
      ) : null}
      {cursor ? (
        <button
          type="button"
          className="interactive-text-button"
          disabled={loading}
          onClick={() => void more()}
        >
          加载更多学习集
        </button>
      ) : null}
    </div>
  );
}

function ConfigurationForm({
  kind,
  studySetId,
  materials,
  record,
  initialTemplate,
  initialPlugin,
  appMode = "template",
  api,
  onCancel,
  onSaved,
}: {
  kind: Kind;
  studySetId?: string;
  materials: MaterialSummary[];
  record: Experience | null;
  initialTemplate: string | null;
  initialPlugin: string | null;
  appMode?: "ai" | "template";
  api: Api;
  onCancel: () => void;
  onSaved: (record: Experience) => void;
}) {
  const auth = useAuth(),
    op = useOrganization(auth.request),
    study = useMemo(() => createStudyApi(auth.request), [auth.request]);
  const [step, setStep] = useState(0),
    [title, setTitle] = useState(record?.title ?? ""),
    [boundSet, setBoundSet] = useState(record?.studySetId ?? studySetId ?? ""),
    [dirty, setDirty] = useState(false),
    [version, setVersion] = useState(record?.version),
    [latest, setLatest] = useState<Experience | null>(null);
  const [sourceIds, setSourceIds] = useState<string[]>(
      record?.sources.map((item) => item.materialId) ?? [],
    ),
    [sourceItems, setSourceItems] = useState<MaterialSummary[]>(
      materials.filter((item) => item.studySetId === boundSet),
    ),
    [sourceCursor, setSourceCursor] = useState<string | null>(null),
    [sourceLoading, setSourceLoading] = useState(false),
    [sourceError, setSourceError] = useState("");
  const [mode, setMode] = useState<"guided" | "quiz" | "explain">(
      record?.data.mode ?? "guided",
    ),
    [goal, setGoal] = useState(record?.data.goal ?? ""),
    [notes, setNotes] = useState(record?.data.notes ?? "");
  const [instructions, setInstructions] = useState(
      record?.data.instructions ?? "",
    ),
    [enabled, setEnabled] = useState(record?.data.enabled ?? true),
    [pluginId, setPluginId] = useState(
      initialPlugin && uuid.test(initialPlugin) ? initialPlugin : "",
    ),
    [plugins, setPlugins] = useState<Experience[]>([]),
    [plugin, setPlugin] = useState<Experience | null>(null),
    [pluginCursor, setPluginCursor] = useState<string | null>(null),
    [pluginLoading, setPluginLoading] = useState(false),
    [pluginError, setPluginError] = useState("");
  const [pairSource, setPairSource] = useState<"manual" | "deck">("manual"),
    [pairs, setPairs] = useState<Pair[]>(
      record?.data.pairs ?? [
        { term: "", definition: "" },
        { term: "", definition: "" },
      ],
    ),
    [decks, setDecks] = useState<Deck[]>([]),
    [deckCursor, setDeckCursor] = useState<string | null>(null),
    [deckId, setDeckId] = useState(""),
    [deckLoading, setDeckLoading] = useState(false),
    [deckError, setDeckError] = useState(""),
    [deckCount, setDeckCount] = useState(0);
  const previousDescription = appDescription(record?.data.description ?? "");
  const [template, setTemplate] = useState(
      record?.data.template ??
        (appMode === "ai" ? "notes" : appInfo(initialTemplate ?? "") ? initialTemplate : "flashcards"),
    ),
    [request, setRequest] = useState(previousDescription.request),
    [theme, setTheme] = useState(previousDescription.theme),
    [font, setFont] = useState(previousDescription.font);
  const lifetime = useRef(new AbortController()),
    materialScope = useRef<AbortController | null>(null),
    deckEpoch = useRef(0),
    attempt = useRef<{ signature: string; input: ExperienceInput } | null>(
      null,
    ),
    clean = useDraftGuard(dirty || !!op.retry);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (kind !== "tutor" || record || !boundSet) return;
    const controller = new AbortController();
    materialScope.current = controller;
    setSourceLoading(true);
    setSourceError("");
    setSourceItems([]);
    setSourceCursor(null);
    setSourceIds([]);
    void study
      .listMaterials(boundSet, undefined, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) {
          setSourceItems(page.items);
          setSourceCursor(page.nextCursor);
          setSourceIds(page.items.slice(0, 1).map((item) => item.id));
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setSourceError(message(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setSourceLoading(false);
      });
    return () => controller.abort();
  }, [study, boundSet, kind, record?.id]);
  useEffect(() => {
    if (kind !== "tutor") return;
    const controller = new AbortController();
    setPluginError("");
    void api
      .list({ kind: "plugin" }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) {
          setPlugins(page.items.filter((item) => item.data.enabled));
          setPluginCursor(page.nextCursor);
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setPluginError(message(reason));
      });
    return () => controller.abort();
  }, [api, kind]);
  useEffect(() => {
    if (!pluginId) {
      setPlugin(null);
      return;
    }
    const controller = new AbortController();
    setPluginLoading(true);
    setPluginError("");
    void api
      .get(pluginId, controller.signal)
      .then((value) => {
        if (value.kind !== "plugin" || !value.data.enabled)
          throw new Error("这个教学插件尚未启用，请选择其他插件。");
        if (!controller.signal.aborted) {
          setPlugin(value);
          setPlugins((old) =>
            old.some((item) => item.id === value.id) ? old : [value, ...old],
          );
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setPlugin(null);
          setPluginError(message(reason));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setPluginLoading(false);
      });
    return () => controller.abort();
  }, [api, pluginId]);
  useEffect(() => {
    ++deckEpoch.current;
    if (kind !== "game" || !boundSet) return;
    const controller = new AbortController();
    setDeckLoading(true);
    setDeckError("");
    setDeckId("");
    setDecks([]);
    setDeckCursor(null);
    void createFlashcardsApi(auth.request, boundSet)
      .list(undefined, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) {
          setDecks(page.items);
          setDeckCursor(page.nextCursor);
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setDeckError(message(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDeckLoading(false);
      });
    return () => controller.abort();
  }, [auth.request, boundSet, kind]);
  const steps =
    kind === "app"
      ? [appMode === "ai" ? "名称与学习集" : "选择模板", "需求与样式", "确认配置"]
      : kind === "game"
        ? ["内容来源", "编辑配对", "确认内容"]
        : kind === "plugin"
          ? ["插件名称", "教学方式", "确认配置"]
          : ["选择资料", "学习目标", "确认会话"];
  const allNotes = [
    notes,
    plugin
      ? `教学插件：${plugin.title}（版本 ${plugin.version}）\n${plugin.data.instructions}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const tutorData = {
    mode,
    goal: goal.trim(),
    notes: allNotes.trim(),
    threadId: record?.data.threadId ?? null,
  };
  const pairError =
    kind === "game"
      ? pairs.length < 2
        ? "至少需要 2 对内容。"
        : pairs.length > 40
          ? "一轮最多保存 40 对。"
          : pairs.some((pair) => !pair.term.trim() || !pair.definition.trim())
            ? "请填写每对的概念与解释。"
            : pairs.some(
                  (pair) =>
                    new TextEncoder().encode(pair.term).length > 2000 ||
                    new TextEncoder().encode(pair.definition).length > 4000,
                )
              ? "有一对文字过长，请缩短概念或解释后再保存。"
              : ""
      : "";
  const promptTooLong =
    kind === "tutor" && tutorPrompt(tutorData).length > 2000;
  const firstReady =
    !!title.trim() &&
    (kind !== "app" || appMode !== "ai" || !!boundSet) &&
    ((kind !== "tutor" && kind !== "game") || !!boundSet) &&
    (kind !== "tutor" ||
      !!record ||
      (sourceIds.length > 0 && !sourceLoading && !sourceError)) &&
    (kind !== "game" ||
      pairSource === "manual" ||
      (!!deckId && !deckLoading && !deckError));
  const configurationReady =
    kind === "plugin"
      ? !!instructions.trim()
      : kind === "tutor"
        ? !!goal.trim() &&
          !promptTooLong &&
          !pluginLoading &&
          (!pluginId || !!plugin)
        : kind === "game"
          ? !pairError
          : true;
  const disabled = op.busy || !!op.retry;
  async function moreMaterials() {
    const controller = materialScope.current;
    if (!sourceCursor || !controller || sourceLoading) return;
    setSourceLoading(true);
    setSourceError("");
    try {
      const page = await study.listMaterials(
        boundSet,
        sourceCursor,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setSourceItems((old) => [
          ...old,
          ...page.items.filter(
            (item) => !old.some((prior) => prior.id === item.id),
          ),
        ]);
        setSourceCursor(page.nextCursor);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setSourceError(message(reason));
    } finally {
      if (!controller.signal.aborted) setSourceLoading(false);
    }
  }
  async function chooseDeck(id: string) {
    setDeckId(id);
    setDirty(true);
    const epoch = ++deckEpoch.current;
    if (!id) return;
    setDeckLoading(true);
    setDeckError("");
    try {
      const detail = await createFlashcardsApi(auth.request, boundSet).get(
        id,
        lifetime.current.signal,
      );
      if (epoch === deckEpoch.current && !lifetime.current.signal.aborted) {
        setDeckCount(detail.cards.length);
        setPairs(
          detail.cards
            .slice(0, 40)
            .map((card) => ({ term: card.front, definition: card.back })),
        );
        if (!title.trim()) setTitle(detail.deck.title + " · 配对");
      }
    } catch (reason) {
      if (epoch === deckEpoch.current && !lifetime.current.signal.aborted)
        setDeckError(message(reason));
    } finally {
      if (epoch === deckEpoch.current && !lifetime.current.signal.aborted)
        setDeckLoading(false);
    }
  }
  async function moreDecks() {
    if (!boundSet || !deckCursor || deckLoading) return;
    const epoch = deckEpoch.current;
    setDeckLoading(true);
    setDeckError("");
    try {
      const page = await createFlashcardsApi(auth.request, boundSet).list(
        deckCursor,
        lifetime.current.signal,
      );
      if (epoch === deckEpoch.current && !lifetime.current.signal.aborted) {
        setDecks((old) => [
          ...old,
          ...page.items.filter(
            (item) => !old.some((prior) => prior.id === item.id),
          ),
        ]);
        setDeckCursor(page.nextCursor);
      }
    } catch (reason) {
      if (epoch === deckEpoch.current && !lifetime.current.signal.aborted)
        setDeckError(message(reason));
    } finally {
      if (epoch === deckEpoch.current && !lifetime.current.signal.aborted)
        setDeckLoading(false);
    }
  }
  async function morePlugins() {
    if (!pluginCursor || pluginLoading) return;
    setPluginLoading(true);
    setPluginError("");
    try {
      const page = await api.list(
        { kind: "plugin", cursor: pluginCursor },
        lifetime.current.signal,
      );
      if (!lifetime.current.signal.aborted) {
        setPlugins((old) => [
          ...old,
          ...page.items.filter(
            (item) =>
              item.data.enabled && !old.some((prior) => prior.id === item.id),
          ),
        ]);
        setPluginCursor(page.nextCursor);
      }
    } catch (reason) {
      if (!lifetime.current.signal.aborted) setPluginError(message(reason));
    } finally {
      if (!lifetime.current.signal.aborted) setPluginLoading(false);
    }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    if (step < 2) {
      if (step === 0 ? firstReady : configurationReady)
        setStep((value) => value + 1);
      return;
    }
    if (!firstReady || !configurationReady) return;
    const data: Record<string, unknown> =
      kind === "tutor"
        ? tutorData
        : kind === "plugin"
          ? { instructions: instructions.trim(), enabled }
          : kind === "game"
            ? {
                mode: "matching",
                pairs: pairs.map((pair) => ({
                  term: pair.term.trim(),
                  definition: pair.definition.trim(),
                })),
              }
            : {
                template,
                description: JSON.stringify({ request, theme, font, mode:record ? previousDescription.mode : appMode }),
              };
    const signal = lifetime.current.signal;
    const signature = JSON.stringify({
      kind,
      studySetId: boundSet || null,
      title: title.trim(),
      sourceMaterialIds: sourceIds,
      data,
    });
    if (!attempt.current || attempt.current.signature !== signature)
      attempt.current = {
        signature,
        input: {
          clientRequestId: crypto.randomUUID(),
          kind,
          ...(boundSet ? { studySetId: boundSet } : {}),
          title: title.trim(),
          sourceMaterialIds: kind === "tutor" ? sourceIds : [],
          data,
        },
      };
    const input = attempt.current.input;
    void op.run(async () => {
      try {
        const value = record
          ? await api.update(
              record.id,
              { version: version!, title: title.trim(), data },
              signal,
            )
          : await api.create(input, signal);
        if (signal.aborted) return;
        clean();
        setDirty(false);
        onSaved(value);
      } catch (reason) {
        if ((reason as { status?: number }).status === 409 && record) {
          const current = await api.get(record.id, signal);
          if (!signal.aborted) setLatest(current);
        }
        throw reason;
      }
    }, true);
  }
  return (
    <section className={`interactive-pages interactive-creator is-${kind}`}>
      <header className="interactive-create-header">
        <span>
          <img src={"/assets/studyc/" + meta[kind].image} alt="" />
        </span>
        <h1>{record ? "编辑配置" : meta[kind].create}</h1>
        <button className="btn" disabled={op.busy} onClick={onCancel}>
          <X size={16} />
          退出
        </button>
      </header>
      <div className="interactive-create-layout">
        <form onSubmit={save} onChange={() => setDirty(true)}>
          <div className="interactive-steps">
            {steps.map((label, index) => (
              <span
                className={
                  step === index ? "active" : step > index ? "complete" : ""
                }
                key={label}
              >
                <i>{step > index ? <Check size={12} /> : index + 1}</i>
                {label}
              </span>
            ))}
          </div>
          <p className="interactive-step-number">步骤 {step + 1} / 3</p>
          <h2>
            {step === 0
              ? kind === "app"
                ? "你想怎样使用这个学习工具？"
                : kind === "game"
                  ? "从哪些内容开始配对？"
                  : kind === "plugin"
                    ? "给你的教学方式起个名字。"
                    : "选择这次想学的资料。"
              : step === 1
                ? kind === "game"
                  ? "把概念和解释配好。"
                  : kind === "plugin"
                    ? "你希望小C怎样回应？"
                    : kind === "app"
                      ? "留下你的需求和样式。"
                      : "这次想弄懂什么？"
                : "确认后，保存到自己的学习空间。"}
          </h2>
          <fieldset disabled={disabled}>
            {step === 0 ? (
              <>
                <label className="interactive-field-label">
                  名称
                  <input
                    className="field"
                    aria-label="名称"
                    maxLength={160}
                    required
                    autoFocus
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={
                      kind === "tutor"
                        ? "例如：弄懂这份笔记"
                        : kind === "game"
                          ? "例如：我的概念配对"
                          : kind === "plugin"
                            ? "例如：耐心的提问老师"
                            : "例如：我的每日复习"
                    }
                  />
                </label>
                {kind !== "plugin" ? (
                  <StudySetPicker
                    value={boundSet}
                    disabled={!!record || !!studySetId}
                    optional={kind === "app" && appMode !== "ai"}
                    onChange={(value) => {
                      ++deckEpoch.current;
                      setBoundSet(value);
                      setSourceIds([]);
                      setDeckId("");
                      setDirty(true);
                    }}
                  />
                ) : null}
                {kind === "tutor" ? (
                  record ? (
                    <div className="interactive-fixed-sources">
                      <p>
                        资料来源在创建时固定；编辑目标不会改写原来的资料快照。
                      </p>
                      {record.sources.map((item) => (
                        <span key={item.materialId}>
                          <FileText size={14} />
                          {item.title} · v{item.version}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="interactive-material-choices">
                      <div>
                        <strong>本次学习资料</strong>
                        <small>{sourceIds.length} / 5</small>
                      </div>
                      {sourceLoading ? (
                        <p role="status">正在读取资料…</p>
                      ) : null}
                      {sourceError ? <p role="alert">{sourceError}</p> : null}
                      {!boundSet ? <p>先选择一个学习集。</p> : null}
                      {boundSet &&
                      !sourceLoading &&
                      !sourceItems.length &&
                      !sourceError ? (
                        <p>这个学习集还没有资料，请先添加文本或 PDF。</p>
                      ) : null}
                      {sourceItems.map((item) => (
                        <label key={item.id}>
                          <input
                            type="checkbox"
                            checked={sourceIds.includes(item.id)}
                            disabled={
                              !sourceIds.includes(item.id) &&
                              sourceIds.length >= 5
                            }
                            onChange={(event) =>
                              setSourceIds((old) =>
                                event.target.checked
                                  ? [...old, item.id]
                                  : old.filter((id) => id !== item.id),
                              )
                            }
                          />
                          <FileText size={17} />
                          <span>
                            {item.title}
                            <small>版本 {item.version}</small>
                          </span>
                        </label>
                      ))}
                      {sourceCursor ? (
                        <button
                          type="button"
                          className="interactive-text-button"
                          disabled={sourceLoading}
                          onClick={() => void moreMaterials()}
                        >
                          加载更多资料
                        </button>
                      ) : null}
                    </div>
                  )
                ) : null}
                {kind === "game" ? (
                  <>
                    <div className="interactive-option-tabs">
                      <button
                        type="button"
                        aria-pressed={pairSource === "manual"}
                        onClick={() => setPairSource("manual")}
                      >
                        <Edit3 size={17} />
                        自己编写
                      </button>
                      <button
                        type="button"
                        aria-pressed={pairSource === "deck"}
                        onClick={() => setPairSource("deck")}
                        disabled={!boundSet}
                      >
                        <Layers size={17} />
                        从已有闪卡
                      </button>
                    </div>
                    {pairSource === "deck" ? (
                      <>
                        <label className="interactive-field-label">
                          选择牌组
                          <select
                            className="field"
                            aria-label="选择牌组"
                            value={deckId}
                            disabled={deckLoading}
                            onChange={(event) =>
                              void chooseDeck(event.target.value)
                            }
                          >
                            <option value="">请选择牌组</option>
                            {decks.map((deck) => (
                              <option value={deck.id} key={deck.id}>
                                {deck.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        {deckLoading ? (
                          <p role="status">正在读取闪卡…</p>
                        ) : null}
                        {deckError ? <p role="alert">{deckError}</p> : null}
                        {deckCursor ? (
                          <button
                            type="button"
                            className="interactive-text-button"
                            disabled={deckLoading}
                            onClick={() => void moreDecks()}
                          >
                            加载更多牌组
                          </button>
                        ) : null}
                        {deckId && !deckLoading && !deckError ? (
                          <p className="interactive-help">
                            已读取 {deckCount} 张卡片
                            {deckCount > 40 ? "，本轮使用前 40 张" : ""}
                            ，下一步可编辑配对内容。
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <p className="interactive-help">
                        下一步填写至少两组概念与解释。内容会保存为独立的配对快照。
                      </p>
                    )}
                  </>
                ) : null}
                {kind === "app" && appMode !== "ai" ? (
                  <div className="interactive-template-options">
                    {templates.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        aria-pressed={template === item.id}
                        onClick={() => {
                          setTemplate(item.id);
                          setDirty(true);
                        }}
                      >
                        <img src={"/assets/studyc/" + item.image} alt="" />
                        <strong>{item.title}</strong>
                        <span>{item.text}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                {kind === "plugin" ? (
                  <p className="interactive-help">
                    插件保存的是你的教学要求。创建辅导时选择它，再确认带入首问的内容。
                  </p>
                ) : null}
              </>
            ) : step === 1 ? (
              <>
                {kind === "tutor" ? (
                  <>
                    <div className="interactive-mode-options">
                      {Object.entries(modes).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={mode === value}
                          onClick={() => {
                            setMode(value as typeof mode);
                            setDirty(true);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <label className="interactive-field-label">
                      学习目标
                      <textarea
                        className="field"
                        aria-label="学习目标"
                        rows={3}
                        maxLength={600}
                        required
                        value={goal}
                        onChange={(event) => setGoal(event.target.value)}
                        placeholder="用自己的话说出这次想学会什么。"
                      />
                    </label>
                    <label className="interactive-field-label">
                      补充要求
                      <textarea
                        className="field"
                        aria-label="补充要求"
                        rows={3}
                        maxLength={1500}
                        value={notes}
                        onChange={(event) => setNotes(event.target.value)}
                        placeholder="例如：先问一个问题，再给提示。"
                      />
                    </label>
                    <label className="interactive-field-label">
                      附加教学插件
                      <select
                        className="field"
                        aria-label="附加教学插件"
                        value={pluginId}
                        disabled={pluginLoading}
                        onChange={(event) => setPluginId(event.target.value)}
                      >
                        <option value="">不附加插件</option>
                        {plugins.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    {pluginLoading ? <p role="status">正在读取插件…</p> : null}
                    {pluginError ? <p role="alert">{pluginError}</p> : null}
                    {pluginCursor ? (
                      <button
                        type="button"
                        className="interactive-text-button"
                        disabled={pluginLoading}
                        onClick={() => void morePlugins()}
                      >
                        加载更多插件
                      </button>
                    ) : null}
                    {plugin ? (
                      <div className="interactive-plugin-snapshot">
                        <strong>
                          {plugin.title} · v{plugin.version}
                        </strong>
                        <p>{plugin.data.instructions}</p>
                        <small>教学要求会作为本次辅导首问的一部分保存。</small>
                      </div>
                    ) : null}
                    {promptTooLong ? (
                      <p role="alert">
                        目标和教学要求合计超过聊天的 2,000
                        字限制，请缩短后继续。
                      </p>
                    ) : null}
                  </>
                ) : null}
                {kind === "plugin" ? (
                  <>
                    <label className="interactive-field-label">
                      教学要求
                      <textarea
                        className="field"
                        aria-label="教学要求"
                        rows={8}
                        maxLength={1500}
                        required
                        value={instructions}
                        onChange={(event) =>
                          setInstructions(event.target.value)
                        }
                        placeholder="例如：每次先问一个具体问题。等我回答后，再用资料解释原因。"
                      />
                    </label>
                    <div className="interactive-instruction-presets">
                      <span>从一种方式开始</span>
                      {[
                        {
                          name: "引导式提问",
                          text: "请先用一个具体问题确认我目前的理解，等我回答后再给简短反馈和下一步提示。不要一次提供完整答案。",
                        },
                        {
                          name: "生活中的例子",
                          text: "请用清楚的中文和具体的生活例子解释概念，说明它适用的条件，最后让我举一个自己的例子。",
                        },
                      ].map((preset) => (
                        <button
                          type="button"
                          key={preset.name}
                          onClick={() => {
                            setInstructions(preset.text);
                            setDirty(true);
                          }}
                        >
                          {preset.name}
                        </button>
                      ))}
                    </div>
                    <label className="interactive-checkbox">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(event) => setEnabled(event.target.checked)}
                      />
                      启用，可在创建辅导时选择
                    </label>
                  </>
                ) : null}
                {kind === "game" ? (
                  <>
                    <div className="interactive-pair-editor">
                      {pairs.map((pair, index) => (
                        <div key={index}>
                          <span>{index + 1}</span>
                          <label>
                            概念
                            <input
                              className="field"
                              aria-label={`第 ${index + 1} 对概念`}
                              value={pair.term}
                              maxLength={1600}
                              onChange={(event) =>
                                setPairs((old) =>
                                  old.map((item, i) =>
                                    i === index
                                      ? { ...item, term: event.target.value }
                                      : item,
                                  ),
                                )
                              }
                            />
                          </label>
                          <label>
                            解释
                            <textarea
                              className="field"
                              aria-label={`第 ${index + 1} 对解释`}
                              value={pair.definition}
                              maxLength={3000}
                              rows={2}
                              onChange={(event) =>
                                setPairs((old) =>
                                  old.map((item, i) =>
                                    i === index
                                      ? {
                                          ...item,
                                          definition: event.target.value,
                                        }
                                      : item,
                                  ),
                                )
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`移除第 ${index + 1} 对`}
                            disabled={pairs.length <= 2}
                            onClick={() => {
                              setPairs((old) =>
                                old.filter((_, i) => i !== index),
                              );
                              setDirty(true);
                            }}
                          >
                            <X size={16} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={pairs.length >= 40}
                      onClick={() => {
                        setPairs((old) => [
                          ...old,
                          { term: "", definition: "" },
                        ]);
                        setDirty(true);
                      }}
                    >
                      <Plus size={15} />
                      再添加一对
                    </button>
                    {pairError ? (
                      <p className="interactive-help" role="status">
                        {pairError}
                      </p>
                    ) : null}
                    <p className="interactive-help">
                      相同词语仍按每一组配对分别计算；保存后不会随原牌组编辑而变化。
                    </p>
                  </>
                ) : null}
                {kind === "app" ? (
                  <>
                    <label className="interactive-field-label">
                      需求与使用说明
                      <textarea
                        className="field"
                        aria-label="需求与使用说明"
                        rows={5}
                        maxLength={2000}
                        value={request}
                        onChange={(event) => setRequest(event.target.value)}
                        placeholder="写下这个学习入口的用途、想复习的内容或自己的使用方法。"
                      />
                    </label>
                    <p className="interactive-help">
                      {appMode === "ai" ? "先保存名称和样式，下一页明确选择资料版本并确认生成。此处保存不会调用模型。" : "这是可保存的模板配置。学习内容和答题仍使用已接入的真实工具。"}
                    </p>
                    <fieldset className="interactive-style-choices">
                      <legend>配色</legend>
                      {[
                        { value: "cream", name: "暖纸色" },
                        { value: "teal", name: "海洋青" },
                        { value: "purple", name: "柔紫色" },
                      ].map((item) => (
                        <button
                          type="button"
                          key={item.value}
                          className={"theme-" + item.value}
                          aria-pressed={theme === item.value}
                          onClick={() => {
                            setTheme(item.value);
                            setDirty(true);
                          }}
                        >
                          <i />
                          {item.name}
                        </button>
                      ))}
                    </fieldset>
                    <fieldset className="interactive-style-choices">
                      <legend>预览字体</legend>
                      <button
                        type="button"
                        aria-pressed={font === "sans"}
                        onClick={() => {
                          setFont("sans");
                          setDirty(true);
                        }}
                      >
                        Inter · 简洁
                      </button>
                      <button
                        type="button"
                        aria-pressed={font === "serif"}
                        onClick={() => {
                          setFont("serif");
                          setDirty(true);
                        }}
                      >
                        Bitter · 阅读
                      </button>
                    </fieldset>
                  </>
                ) : null}
              </>
            ) : (
              <div className="interactive-confirm">
                <h3>{title}</h3>
                <dl>
                  <div>
                    <dt>类型</dt>
                    <dd>{meta[kind].title}</dd>
                  </div>
                  {kind === "tutor" ? (
                    <>
                      <div>
                        <dt>教学方式</dt>
                        <dd>{modes[mode]}</dd>
                      </div>
                      <div>
                        <dt>学习目标</dt>
                        <dd>{goal}</dd>
                      </div>
                      <div>
                        <dt>资料</dt>
                        <dd>{sourceIds.length} 份，保存创建时的版本</dd>
                      </div>
                      {allNotes ? (
                        <div>
                          <dt>教学要求</dt>
                          <dd>{allNotes}</dd>
                        </div>
                      ) : null}
                    </>
                  ) : kind === "game" ? (
                    <>
                      <div>
                        <dt>配对内容</dt>
                        <dd>{pairs.length} 对概念与解释</dd>
                      </div>
                      <div>
                        <dt>运行方式</dt>
                        <dd>根据实际配对点击计算本轮成绩</dd>
                      </div>
                    </>
                  ) : kind === "plugin" ? (
                    <>
                      <div>
                        <dt>状态</dt>
                        <dd>{enabled ? "启用" : "停用"}</dd>
                      </div>
                      <div>
                        <dt>教学要求</dt>
                        <dd>{instructions}</dd>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <dt>{appMode === "ai" ? "创建方式" : "模板"}</dt>
                        <dd>{appMode === "ai" ? "AI 生成 · 下一步选择资料并确认请求" : appInfo(template)?.title ?? template}</dd>
                      </div>
                      <div>
                        <dt>需求说明</dt>
                        <dd>{request || "未填写"}</dd>
                      </div>
                      <div>
                        <dt>样式</dt>
                        <dd>
                          {theme === "teal"
                            ? "海洋青"
                            : theme === "purple"
                              ? "柔紫色"
                              : "暖纸色"}{" "}
                          · {font === "serif" ? "Bitter" : "Inter"}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>
              </div>
            )}
          </fieldset>
          <OrganizationStatus
            {...op}
            onRetry={() => {
              if (op.retry) void op.run(op.retry, true);
            }}
          />
          {latest ? (
            <div className="interactive-conflict">
              <h3>配置已在其他页面更新</h3>
              <p>
                你的输入已保留。云端版本 {latest.version}：{latest.title}
              </p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setVersion(latest.version);
                  setLatest(null);
                  op.clearError();
                }}
              >
                保留我的输入继续编辑
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  clean();
                  onSaved(latest);
                }}
              >
                改用云端版本
              </button>
            </div>
          ) : null}
          <footer className="interactive-wizard-actions">
            {step > 0 ? (
              <button
                type="button"
                className="btn"
                disabled={disabled}
                onClick={() => setStep((value) => value - 1)}
              >
                <ArrowLeft size={15} />
                上一步
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                disabled={op.busy}
                onClick={onCancel}
              >
                取消
              </button>
            )}
            <button
              className="btn btn-black"
              disabled={
                disabled ||
                !!latest ||
                (step === 0 ? !firstReady : !configurationReady)
              }
            >
              {op.busy ? (
                <>
                  <LoaderCircle size={16} />
                  正在保存…
                </>
              ) : step === 2 ? (
                <>
                  <Check size={16} />
                  保存
                  {kind === "tutor"
                    ? "会话"
                    : kind === "plugin"
                      ? "插件"
                      : kind === "game"
                        ? "游戏"
                        : "应用"}
                </>
              ) : (
                <>
                  下一步
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </footer>
        </form>
        <aside
          className={`interactive-create-aside ${kind === "app" ? "theme-" + theme : ""}`}
        >
          <img src={"/assets/studyc/" + meta[kind].image} alt="" />
          <h3>
            {kind === "tutor"
              ? "围绕你的问题，慢慢想明白。"
              : kind === "game"
                ? "让概念和解释重新相遇。"
                : kind === "plugin"
                  ? "找到适合自己的教学节奏。"
                  : "为下一次学习留一个入口。"}
          </h3>
          <p>
            {kind === "game"
              ? "从保存的内容开始。配对、反馈、再试一次。"
              : kind === "plugin"
                ? "你的要求会保存为有版本的配置，并在新辅导中实际带入首问。"
                : kind === "tutor"
                  ? "目标和资料会保存下来。进入会话后，由你确认并发送第一条问题。"
                  : appMode === "ai" ? "先保留你的想法，再用真实资料生成。每一次修改都会另存版本，随时回来继续。" : "保存需求与样式，预览之后打开真实工具；专注计时可直接运行。"}
          </p>
        </aside>
      </div>
    </section>
  );
}

function SourceSnapshots({ record }: { record: Experience }) {
  return record.sources.length ? (
    <section className="interactive-source-snapshots">
      <h2>创建时的资料版本</h2>
      {record.sources.map((source) => (
        <details key={source.materialId}>
          <summary>
            <FileText size={15} />
            {source.title}
            <small>v{source.version}</small>
          </summary>
          <pre>{source.body}</pre>
        </details>
      ))}
    </section>
  ) : null;
}

function TutorWorkspace({
  record,
  api,
  materials,
  onSaved,
  onNavigate,
}: {
  record: Experience;
  api: Api;
  materials: MaterialSummary[];
  onSaved: (record: Experience) => void;
  onNavigate: (path: string) => boolean;
}) {
  const auth = useAuth(),
    study = useMemo(() => createStudyApi(auth.request), [auth.request]),
    setId = record.studySetId;
  const [threadId, setThreadId] = useState<string | undefined>(
      record.data.threadId ?? undefined,
    ),
    [reset, setReset] = useState(0),
    [sourceItems, setSourceItems] = useState<MaterialSummary[]>(
      materials.filter((item) => item.studySetId === setId),
    ),
    [sourceLoading, setSourceLoading] = useState(true),
    [sourceError, setSourceError] = useState(""),
    [revision, setRevision] = useState(0),
    [linkError, setLinkError] = useState(""),
    [savingLink, setSavingLink] = useState(false),
    [pending, setPending] = useState<{
      threadId: string | null;
      version: number;
      data: Record<string, any>;
    } | null>(null);
  const current = useRef(record),
    scope = useRef(new AbortController()),
    pendingRef = useRef(pending),
    saveLock = useRef(false);
  current.current = record;
  pendingRef.current = pending;
  useDraftGuard(!!pending);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);
  const sourceKey = record.sources.map((source) => source.materialId).join(":");
  useEffect(() => {
    if (!setId) {
      setSourceLoading(false);
      setSourceError("这份辅导还没有关联学习集，请从学习集重新创建。");
      return;
    }
    const controller = new AbortController();
    setSourceLoading(true);
    setSourceError("");
    const available = materials.filter((item) => item.studySetId === setId);
    const missing = record.sources.filter(
      (source) => !available.some((item) => item.id === source.materialId),
    );
    void Promise.allSettled(
      missing.map((source) =>
        study.getMaterial(setId, source.materialId, controller.signal),
      ),
    ).then((results) => {
      if (controller.signal.aborted) return;
      setSourceItems([
        ...available,
        ...results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        ),
      ]);
      if (results.some((result) => result.status === "rejected"))
        setSourceError(
          "部分当前资料暂时无法读取。历史对话和创建时快照仍保留，请确认本轮资料选择。",
        );
      setSourceLoading(false);
    });
    return () => controller.abort();
  }, [study, setId, sourceKey, materials, revision]);
  async function persist(intent: {
    threadId: string | null;
    version: number;
    data: Record<string, any>;
  }) {
    if (saveLock.current) return;
    saveLock.current = true;
    setSavingLink(true);
    setLinkError("");
    const signal = scope.current.signal;
    try {
      const value = await api.update(
        record.id,
        { version: intent.version, data: intent.data },
        signal,
      );
      if (signal.aborted) return;
      setPending(null);
      onSaved(value);
    } catch (reason) {
      if (signal.aborted) return;
      try {
        const value = await api.get(record.id, signal);
        if (signal.aborted) return;
        if (value.kind === "tutor" && value.data.threadId === intent.threadId) {
          setPending(null);
          onSaved(value);
        } else setLinkError(message(reason));
      } catch {
        if (!signal.aborted) setLinkError(message(reason));
      }
    } finally {
      if (!signal.aborted) {
        saveLock.current = false;
        setSavingLink(false);
      }
    }
  }
  function chatNavigate(path: string) {
    if (!setId) return false;
    const prefix = studySetPath(setId) + "/chat/";
    if (!path.startsWith(prefix)) return onNavigate(path);
    const id = path.slice(prefix.length);
    if ((id !== "new" && !uuid.test(id)) || saveLock.current) return false;
    const target = id === "new" ? null : id;
    if (target === (threadId ?? null)) return true;
    const intent = {
      threadId: target,
      version: current.current.version,
      data: { ...current.current.data, threadId: target },
    };
    setThreadId(target ?? undefined);
    if (!target) setReset((value) => value + 1);
    setPending(intent);
    pendingRef.current = intent;
    void persist(intent);
    return true;
  }
  async function resolveLink() {
    const previous = pendingRef.current;
    if (!previous || saveLock.current) return;
    saveLock.current = true;
    setSavingLink(true);
    try {
      const value = await api.get(record.id, scope.current.signal);
      if (scope.current.signal.aborted) return;
      if (value.kind !== "tutor") throw new Error("辅导记录类型已变化。");
      onSaved(value);
      const intent = {
        threadId: previous.threadId,
        version: value.version,
        data: { ...value.data, threadId: previous.threadId },
      };
      setPending(intent);
      pendingRef.current = intent;
      saveLock.current = false;
      await persist(intent);
    } catch (reason) {
      if (!scope.current.signal.aborted) setLinkError(message(reason));
    } finally {
      if (!scope.current.signal.aborted) {
        saveLock.current = false;
        setSavingLink(false);
      }
    }
  }
  const tooLong = tutorPrompt(record.data).length > 2000;
  return (
    <div className="interactive-tutor-workspace">
      <aside className="interactive-tutor-goal">
        <img src="/assets/studyc/xiaoc-avatar.svg" alt="小C" />
        <small>{modes[record.data.mode as keyof typeof modes]}</small>
        <h1>{record.title}</h1>
        <h2>这次的学习目标</h2>
        <p>{record.data.goal}</p>
        {record.data.notes ? (
          <details>
            <summary>教学要求</summary>
            <p>{record.data.notes}</p>
          </details>
        ) : null}
        <p className="interactive-footnote">
          第一条问题已带入目标和教学方式。确认后发送，由小C根据你的回答继续对话。
        </p>
        <SourceSnapshots record={record} />
      </aside>
      <div className="interactive-tutor-chat">
        {savingLink ? (
          <p role="status" className="interactive-link-status">
            <LoaderCircle size={15} />
            正在保存会话关联…
          </p>
        ) : null}
        {pending && linkError ? (
          <div className="interactive-error" role="alert">
            <p>当前聊天已打开，会话关联尚未保存：{linkError}</p>
            <button
              className="btn"
              onClick={() => void persist(pending)}
              disabled={savingLink}
            >
              重试保存关联
            </button>
            <button
              className="btn"
              onClick={() => void resolveLink()}
              disabled={savingLink}
            >
              读取最新配置后关联
            </button>
          </div>
        ) : null}
        {sourceError ? (
          <div className="interactive-error" role="alert">
            <p>{sourceError}</p>
            <button
              className="btn"
              onClick={() => setRevision((value) => value + 1)}
            >
              重新读取资料
            </button>
          </div>
        ) : null}
        {sourceLoading ? (
          <p role="status" className="interactive-loading">
            <LoaderCircle size={18} />
            正在核对辅导资料…
          </p>
        ) : null}
        {tooLong ? (
          <p role="alert">
            保存的目标与教学要求超过当前聊天首问限制，请先通过“编辑配置”缩短到
            2,000 字以内。
          </p>
        ) : setId ? (
          <div inert={savingLink}>
            <ChatPanel
              key={record.id + ":" + reset}
              studySetId={setId}
              threadId={threadId}
              materials={sourceItems}
              onNavigate={chatNavigate}
              initialDraft={
                threadId
                  ? undefined
                  : {
                      question: tutorPrompt(record.data),
                      materialIds: record.sources.map(
                        (source) => source.materialId,
                      ),
                    }
              }
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PluginDetail({
  record,
  studySetId,
  onNavigate,
}: {
  record: Experience;
  studySetId?: string;
  onNavigate: (path: string) => boolean;
}) {
  const [setId, setSetId] = useState(studySetId ?? record.studySetId ?? "");
  return (
    <div className="interactive-plugin-detail">
      <div className="interactive-object-intro">
        <img src="/assets/studyc/pictogram-chat.svg" alt="" />
        <div>
          <small>我的教学插件 · v{record.version}</small>
          <h1>{record.title}</h1>
          <p>
            {record.data.enabled
              ? "已启用，可用于新的文字辅导。"
              : "已停用，编辑配置后可重新启用。"}
          </p>
        </div>
      </div>
      <section>
        <h2>小C的教学要求</h2>
        <p className="interactive-plugin-instructions">
          {record.data.instructions}
        </p>
      </section>
      <section className="interactive-plugin-apply">
        <h2>用于一次新的辅导</h2>
        <StudySetPicker value={setId} onChange={setSetId} />
        <button
          className="btn btn-black"
          disabled={!setId || !record.data.enabled}
          onClick={() =>
            onNavigate(
              studySetPath(setId) + "/tutor-me?view=create&plugin=" + record.id,
            )
          }
        >
          <MessageCircle size={16} />
          带着这个插件开始
        </button>
        <p className="interactive-help">
          下一步选择资料和目标，确认带入首问的教学要求。
        </p>
      </section>
    </div>
  );
}

function shuffled<T>(items: T[]) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}
function MatchGame({ pairs, title }: { pairs: Pair[]; title: string }) {
  const [cards, setCards] = useState(() =>
      shuffled(
        pairs.flatMap((pair, index) => [
          { id: index + ":term", pair: index, text: pair.term },
          { id: index + ":definition", pair: index, text: pair.definition },
        ]),
      ),
    ),
    [chosen, setChosen] = useState<string[]>([]),
    [matched, setMatched] = useState<number[]>([]),
    [attempts, setAttempts] = useState(0),
    [wrong, setWrong] = useState(false),
    [started, setStarted] = useState<number | null>(null),
    [elapsed, setElapsed] = useState(0),
    [announcement, setAnnouncement] = useState("选择两张互相对应的卡片。");
  const lock = useRef(false),
    delay = useRef<ReturnType<typeof setTimeout> | null>(null),
    startedRef = useRef<number | null>(null);
  const complete = matched.length === pairs.length;
  useEffect(() => {
    if (!started || complete) return;
    const tick = setInterval(() => setElapsed(Date.now() - started), 250);
    return () => clearInterval(tick);
  }, [started, complete]);
  useEffect(
    () => () => {
      if (delay.current) clearTimeout(delay.current);
    },
    [],
  );
  function pick(id: string) {
    const card = cards.find((item) => item.id === id);
    if (
      !card ||
      lock.current ||
      chosen.includes(id) ||
      matched.includes(card.pair) ||
      complete
    )
      return;
    if (!startedRef.current) {
      startedRef.current = Date.now();
      setStarted(startedRef.current);
    }
    if (!chosen.length) {
      setChosen([id]);
      return;
    }
    const first = cards.find((item) => item.id === chosen[0])!;
    setChosen([first.id, id]);
    setAttempts((value) => value + 1);
    if (first.pair === card.pair) {
      const next = [...matched, card.pair];
      setMatched(next);
      setChosen([]);
      setAnnouncement(
        next.length === pairs.length
          ? `全部 ${pairs.length} 对已完成。`
          : "配对正确。继续下一组。",
      );
      if (next.length === pairs.length && startedRef.current)
        setElapsed(Date.now() - startedRef.current);
    } else {
      lock.current = true;
      setWrong(true);
      setAnnouncement("这两张还不对应，再试一次。");
      delay.current = setTimeout(() => {
        setChosen([]);
        setWrong(false);
        lock.current = false;
        delay.current = null;
      }, 750);
    }
  }
  function replay() {
    if (delay.current) clearTimeout(delay.current);
    delay.current = null;
    lock.current = false;
    startedRef.current = null;
    setCards(
      shuffled(
        pairs.flatMap((pair, index) => [
          { id: index + ":term", pair: index, text: pair.term },
          { id: index + ":definition", pair: index, text: pair.definition },
        ]),
      ),
    );
    setChosen([]);
    setMatched([]);
    setAttempts(0);
    setWrong(false);
    setStarted(null);
    setElapsed(0);
    setAnnouncement("新的一轮，选择两张互相对应的卡片。");
  }
  return (
    <section className="interactive-match-game">
      <header>
        <div>
          <small>知识配对</small>
          <h1>{title}</h1>
        </div>
        <button className="btn" onClick={replay}>
          <RotateCcw size={15} />
          重新开始
        </button>
      </header>
      <div className="interactive-game-stats">
        <span>
          <Clock3 size={16} />
          {(elapsed / 1000).toFixed(1)} 秒
        </span>
        <span>
          {matched.length} / {pairs.length} 对
        </span>
        <span>{attempts} 次配对尝试</span>
      </div>
      <p className="interactive-game-feedback" role="status" aria-live="polite">
        {announcement}
      </p>
      {complete ? (
        <div className="interactive-game-result">
          <span>
            <Check size={35} />
          </span>
          <h2>全部配对完成</h2>
          <p>
            完成 {matched.length} 对 · 尝试 {attempts} 次 · 配对正确率{" "}
            {attempts ? Math.round((100 * matched.length) / attempts) : 0}%
          </p>
          <button className="btn btn-black" onClick={replay}>
            <RotateCcw size={16} />
            再玩一轮
          </button>
        </div>
      ) : null}
      <div className="interactive-match-board">
        {cards.map((card) => (
          <button
            key={card.id}
            className={`${chosen.includes(card.id) ? "is-selected" : ""} ${matched.includes(card.pair) ? "is-matched" : ""} ${wrong && chosen.includes(card.id) ? "is-wrong" : ""}`}
            disabled={matched.includes(card.pair) || complete}
            aria-pressed={chosen.includes(card.id)}
            aria-label={card.text}
            onClick={() => pick(card.id)}
          >
            {matched.includes(card.pair) ? <Check size={20} /> : null}
            <span>{card.text}</span>
          </button>
        ))}
      </div>
      <p className="interactive-footnote">
        从第一次点击开始计时。成绩只统计本轮实际配对，重开页面会开始新一轮。
      </p>
    </section>
  );
}

function AppDetail({
  record,
  running,
  onRun,
  onNavigate,
  onBuild,
}: {
  record: Experience;
  running: boolean;
  onRun: () => void;
  onNavigate: (path: string) => boolean;
  onBuild: () => void;
}) {
  const auth = useAuth(), versionApi = useMemo(() => record.studySetId ? createMiniAppApi(auth.request,record.studySetId,record.id) : null,[auth.request,record.studySetId,record.id]);
  const [latestVersion,setLatestVersion] = useState<number|null>(null);
  useEffect(() => { const controller = new AbortController();setLatestVersion(null);if(versionApi)void versionApi.versions(undefined,controller.signal).then(page=>{if(!controller.signal.aborted)setLatestVersion(page.items[0]?.version??null);}).catch(()=>{});return()=>controller.abort(); },[versionApi]);
  const saved = appDescription(record.data.description),
    template = appInfo(record.data.template),
    [setId, setSetId] = useState(record.studySetId ?? "");
  const tool =
    record.data.template === "flashcards"
      ? "/flashcards"
      : record.data.template === "quiz"
        ? "/practice"
        : record.data.template === "notes"
          ? "/materials"
          : record.data.template === "matching"
            ? "/arcade"
            : "/read";
  return (<>
    <div className="mini-app-create-back"><span>{latestVersion ? "这项应用已有保存的生成版本，打开后可预览、运行或继续修改。" : "把你的资料变成可以运行的小应用，保存每次生成与修改。"}</span><button className="btn btn-black" onClick={onBuild}><Sparkles size={15}/>{latestVersion ? "打开已保存应用 v"+latestVersion : "AI 生成与版本"}<ArrowRight size={15}/></button></div>
    <div
      className={`interactive-app-builder theme-${saved.theme} font-${saved.font}`}
    >
      <aside className="interactive-app-config">
        <span className="interactive-app-label">
          <Puzzle size={15} />
          模板配置 · v{record.version}
        </span>
        <h1>{record.title}</h1>
        <h2>需求与使用说明</h2>
        <p>{saved.request || "为自己保留的学习工具入口。"}</p>
        <dl>
          <div>
            <dt>使用模板</dt>
            <dd>{template?.title ?? record.data.template}</dd>
          </div>
          <div>
            <dt>配色</dt>
            <dd>
              {saved.theme === "teal"
                ? "海洋青"
                : saved.theme === "purple"
                  ? "柔紫色"
                  : "暖纸色"}
            </dd>
          </div>
          <div>
            <dt>预览字体</dt>
            <dd>{saved.font === "serif" ? "Bitter" : "Inter"}</dd>
          </div>
        </dl>
        <p className="interactive-help">
          这是可编辑的学习模板，需求说明用于记录你的用途。当前支持模板内的操作。
        </p>
      </aside>
      <section className="interactive-app-preview">
        <header>
          <span>
            <Grid2X2 size={15} />
            {running ? "运行" : "预览"}
          </span>
          <span>{template?.title ?? "学习工具"}</span>
        </header>
        {record.data.template === "timer" && running ? (
          <FocusSession />
        ) : (
          <div className="interactive-app-preview-body">
            <img
              src={
                "/assets/studyc/" + (template?.image ?? "pictogram-read.svg")
              }
              alt=""
            />
            <h2>{record.title}</h2>
            <p>{template?.text ?? "打开学习集内的真实学习工具。"}</p>
            {record.data.template !== "timer" ? (
              <StudySetPicker
                value={setId}
                onChange={setSetId}
                disabled={!!record.studySetId}
              />
            ) : null}
            <button
              className="btn btn-black"
              disabled={running && record.data.template !== "timer" && !setId}
              onClick={() => {
                if (!running) onRun();
                else if (record.data.template !== "timer" && setId)
                  onNavigate(studySetPath(setId) + tool);
              }}
            >
              <Play size={16} />
              {running
                ? "打开" + (template?.title ?? "学习工具")
                : "运行这个应用"}
            </button>
            {running && record.data.template !== "timer" ? (
              <small>将在所选学习集中打开已有工具，保留其中的真实记录。</small>
            ) : null}
          </div>
        )}
      </section>
    </div></>
  );
}

function FocusSession() {
  const [minutes, setMinutes] = useState(25),
    [remaining, setRemaining] = useState(25 * 60000),
    [endAt, setEndAt] = useState<number | null>(null),
    [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (endAt === null) return;
    const tick = () => {
      const instant = Date.now();
      setNow(instant);
      if (instant >= endAt) {
        setRemaining(0);
        setEndAt(null);
      }
    };
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [endAt]);
  const left = Math.max(0, endAt === null ? remaining : endAt - now),
    seconds = Math.ceil(left / 1000),
    running = endAt !== null;
  return (
    <div className="interactive-focus-session">
      <img src="/assets/studyc/xiaoc-reading.svg" alt="" />
      <h2>{!left ? "这一段专注，完成了。" : "给这一刻，留一点专注。"}</h2>
      <strong aria-label="剩余时间">
        {String(Math.floor(seconds / 60)).padStart(2, "0")}:
        {String(seconds % 60).padStart(2, "0")}
      </strong>
      <div className="interactive-focus-presets">
        {[10, 25, 50].map((value) => (
          <button
            key={value}
            aria-pressed={minutes === value}
            disabled={running}
            onClick={() => {
              setMinutes(value);
              setRemaining(value * 60000);
            }}
          >
            {value} 分钟
          </button>
        ))}
      </div>
      <div className="interactive-focus-actions">
        <button
          className="btn btn-black"
          disabled={!left}
          onClick={() => {
            if (endAt === null) {
              const instant = Date.now();
              setNow(instant);
              setEndAt(instant + remaining);
            } else {
              setRemaining(Math.max(0, endAt - Date.now()));
              setEndAt(null);
            }
          }}
        >
          {running ? (
            <>
              <Pause size={17} />
              暂停
            </>
          ) : (
            <>
              <Play size={17} />
              开始专注
            </>
          )}
        </button>
        <button
          className="btn"
          onClick={() => {
            setEndAt(null);
            setRemaining(minutes * 60000);
          }}
        >
          <RotateCcw size={16} />
          重置
        </button>
      </div>
      <p>计时保留在当前页面；它不会自动标记计划任务完成。</p>
    </div>
  );
}
