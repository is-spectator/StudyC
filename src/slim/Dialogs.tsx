import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  FileText,
  Sparkles,
  LoaderCircle,
  RefreshCw,
  UploadCloud,
} from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import { createStudyApi, type MaterialSummary } from "../study/api";
import { errorText, today, type Build, type GenerationInput } from "./model";
import Modal from "./Modal";
const definite = (e: unknown) =>
  e instanceof AuthApiError &&
  [400, 403, 404, 409, 413, 422, 429].includes(e.status);
function ErrorBox({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="cloud-error" role="alert">
      <p>{message}</p>
      {onRetry ? (
        <button className="btn" onClick={onRetry}>
          <RefreshCw size={14} />
          重试
        </button>
      ) : null}
    </div>
  );
}
export function UploadDialog({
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
  const telemetry=useAuth();
  const event=(kind:string,id:string)=>{void telemetry.request("/v1/study/learning-events",{method:"POST",body:{kind,operationId:id,studySetId:space}}).catch(()=>{})};
  const [mode, setMode] = useState<"file" | "text">("file"),
    [file, setFile] = useState<File | null>(null),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [drag, setDrag] = useState(false),
    [recognized, setRecognized] = useState(false),
    [recognizing, setRecognizing] = useState(false),
    [imageUrl, setImageUrl] = useState("");
  const isImage =
    mode === "file" && !!file && /\.(png|jpe?g)$/i.test(file.name);
  const imageRequest = useRef<AbortController | null>(null);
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
  useEffect(() => {
    if (!file || !/\.(png|jpe?g)$/i.test(file.name)) {
      setImageUrl("");
      return;
    }
    const url = URL.createObjectURL(file);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  function choose(f: File | undefined) {
    if (!f || busy || pending) return;
    if (!/\.(pdf|txt|md|markdown|png|jpe?g)$/i.test(f.name)) {
      setError("请选择 PDF、TXT、Markdown、JPG 或 PNG 文件。");
      return;
    }
    const max = /\.(txt|md|markdown)$/i.test(f.name)
      ? 1024 * 1024
      : 8 * 1024 * 1024;
    if (!f.size || f.size > max) {
      setError(
        !f.size
          ? "文件是空的，请重新选择。"
          : "图片和 PDF 最多 8 MiB；文本文件最多 1 MiB。",
      );
      return;
    }
    setFile(f);
    setTitle(f.name.replace(/\.[^.]+$/, "").slice(0, 120));
    setBody("");
    setRecognized(false);
    intent.current = null;
    setError("");
  }
  async function readImage() {
    if (!file || busy) return;
    const controller = new AbortController();
    imageRequest.current = controller;
    setBusy(true);
    setRecognizing(true);
    setError("");
    try {
      const result = await api.recognizeImage(
        space,
        file,
        AbortSignal.any([scope.current.signal, controller.signal]),
      );
      if (!scope.current.signal.aborted && !controller.signal.aborted) {
        setBody(result.text);
        setRecognized(true);
      }
    } catch (e) {
      if (!scope.current.signal.aborted && !controller.signal.aborted)
        setError(errorText(e));
    } finally {
      imageRequest.current = null;
      if (!scope.current.signal.aborted) {
        setBusy(false);
        setRecognizing(false);
      }
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (isImage && !recognized) {
      await readImage();
      return;
    }
    setBusy(true);
    setError("");
    intent.current ??= { id: crypto.randomUUID(), file, title, body, mode };
    const i = intent.current;
    event("upload_started",i.id);
    try {
      if (i.mode === "file") {
        if (!i.file) throw new Error("先选择一个文件。");
        if (/\.(png|jpe?g)$/i.test(i.file.name)) {
          if (!i.body.trim())
            throw new AuthApiError(
              "invalid_file",
              "请先识别图片并校对文字。",
              422,
            );
          await api.createMaterial(
            space,
            {
              clientRequestId: i.id,
              title: i.title.trim() || i.file.name.slice(0, 120),
              body: i.body,
            },
            scope.current.signal,
          );
        } else if (/\.pdf$/i.test(i.file.name)) {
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
      event("upload_succeeded",i.id);
      if (!scope.current.signal.aborted) {
        intent.current = null;
        setPending(false);
        onSaved();
      }
    } catch (e) {
      event(definite(e)?"upload_failed":"upload_unknown",i.id);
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
      wide={isImage && recognized}
      onClose={() => {
        if (recognizing) {
          imageRequest.current?.abort();
          onClose();
          return;
        }
        if (!busy && !pending) onClose();
      }}
    >
      <p className="cloud-field-hint">
        从一份讲义、一篇笔记，或一个好奇的问题开始。
      </p>
      <div className="slim-upload-tabs">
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
            <>
              <label
                className={
                  "slim-upload-dropzone" +
                  (drag ? " dragging" : "") +
                  (isImage && recognized ? " is-reviewed" : "")
                }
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
                <strong>
                  {file ? file.name : "把资料拖到这里，或点击选择"}
                </strong>
                <span>
                  {file
                    ? (file.size / 1024).toFixed(0) + " KB"
                    : "PDF、TXT、Markdown、JPG、PNG"}
                </span>
                <small>
                  图片与 PDF 不超过 8 MiB；PDF 最多 30 页；文本不超过 1 MiB
                </small>
                <input
                  type="file"
                  accept=".pdf,.txt,.md,.markdown,.jpg,.jpeg,.png"
                  aria-label="选择学习资料文件"
                  onChange={(e) => choose(e.target.files?.[0])}
                />
              </label>
              {isImage && imageUrl ? (
                <div
                  className={"image-review" + (recognized ? " is-ready" : "")}
                >
                  <figure>
                    <img src={imageUrl} alt="待识别的学习资料" />
                    <figcaption>
                      {recognized ? "对照原图，校对识别结果" : "图片预览"}
                      <a
                        className="trial-text-link"
                        href={imageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        查看原图 <ArrowUpRight size={12} />
                      </a>
                    </figcaption>
                  </figure>
                  {recognized ? (
                    <div className="image-review-text">
                      <p className="image-review-notice" role="status">
                        文字已识别。请核对公式、数字和段落后保存。
                      </p>
                      <label>
                        资料名称
                        <input
                          maxLength={120}
                          required
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                        />
                      </label>
                      <label>
                        识别结果
                        <textarea
                          rows={10}
                          required
                          value={body}
                          onChange={(e) => setBody(e.target.value)}
                        />
                      </label>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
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
          <p className="cloud-loading" role="status">
            <LoaderCircle size={16} className="spin" />
            {recognizing
              ? "正在识别图片中的中英文，请稍候…"
              : "正在保存和读取资料…"}
            {recognizing ? (
              <button
                type="button"
                className="trial-text-link"
                onClick={() => imageRequest.current?.abort()}
              >
                取消识别
              </button>
            ) : null}
          </p>
        ) : null}
        {pending ? (
          <p className="cloud-field-hint">
            上次上传的结果尚未确认，请先核对同一次上传。
          </p>
        ) : null}
        <button
          className="btn btn-black slim-submit"
          disabled={
            busy ||
            (!pending &&
              (mode === "file"
                ? !file || (isImage && recognized && !body.trim())
                : !body.trim()))
          }
        >
          {busy
            ? recognizing
              ? "正在识别…"
              : "正在整理…"
            : pending
              ? "核对上次上传"
              : isImage && !recognized
                ? "识别图片文字"
                : "保存资料"}
          {!busy ? <ArrowRight size={16} /> : null}
        </button>
      </form>
      <p className="cloud-field-hint slim-footnote">
        图片会转换成文字资料，原图仅用于本次识别。复杂公式、手写和图表请对照原图校对；扫描版
        PDF 请先导出为 JPG 或 PNG。
      </p>
    </Modal>
  );
}
export function GenerateDialog({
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
    [defaults, setDefaults] = useState<{
      enabled: boolean;
      chapterPlansEnabled?: boolean;
      profileVersion: number;
      dailyMinutes: number;
      goal: string;
      explanation: string | null;
    } | null>(null),
    [defaultsLoading, setDefaultsLoading] = useState(true),
    [defaultsRevision, setDefaultsRevision] = useState(0),
    [personalize, setPersonalize] = useState(true),
    [error, setError] = useState("");
  const dirty = useRef({ minutes: false, goal: false, days: false });
  const intent = useRef<GenerationInput | null>(null),
    scope = useRef(new AbortController());
  useEffect(() => {
    const c = new AbortController();
    scope.current = c;
    setDefaultsLoading(true);
    setError("");
    void auth
      .request<{
        enabled: boolean;
        chapterPlansEnabled?: boolean;
        profileVersion: number;
        dailyMinutes: number;
        goal: string;
        explanation: string | null;
      }>(root + "/slim-plans/defaults", { signal: c.signal })
      .then((d) => {
        if (!c.signal.aborted) {
          setDefaults(d);
          if (!dirty.current.minutes && !intent.current)
            setMinutes(personalize ? d.dailyMinutes : 30);
          if (!dirty.current.goal && !intent.current)
            setGoal(personalize ? d.goal : "");
          setDefaultsLoading(false);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setError(errorText(e));
          setDefaultsLoading(false);
        }
      });
    return () => c.abort();
  }, [auth.request, root, defaultsRevision, personalize]);
  async function generate(e: FormEvent) {
    e.preventDefault();
    if (busy || defaultsLoading || !defaults) return;
    const signal = scope.current.signal;
    setBusy(true);
    setError("");
    intent.current ??= {
      clientRequestId: crypto.randomUUID(),
      ...(defaults.enabled
        ? {
            personalize,
            defaultsVersion: defaults.profileVersion,
            ...(dirty.current.goal ? { goal: goal.trim() } : {}),
            ...(dirty.current.days ? { days } : {}),
            ...(dirty.current.minutes ? { dailyMinutes: minutes } : {}),
          }
        : { goal: goal.trim(), days, dailyMinutes: minutes }),
      startDate: today(),
      sources: materials
        .filter((s) => picked.includes(s.id))
        .map((s) => ({ materialId: s.id, version: s.version })),
    };
    try {
      const result = await auth.request<{ build: Build }>(
        root + "/slim-plans",
        { method: "POST", body: intent.current, signal },
      );
      if (!signal.aborted) {
        intent.current = null;
        setPending(false);
        onCreated(result.build);
      }
    } catch (e) {
      if (!signal.aborted) {
        if (definite(e)) {
          intent.current = null;
          setPending(false);
        } else setPending(true);
        setError(errorText(e));
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <Modal
      title="安排下一段学习"
      onClose={() => {
        if (!busy && !pending) onClose();
      }}
    >
      <p className="cloud-field-hint">
        不用填很多。告诉小C学什么、留多少时间就好。
      </p>
      {defaultsLoading ? (
        <p role="status">正在读取计划默认值…</p>
      ) : defaults?.enabled ? (
        <div className="cloud-archive-note">
          <label>
            <input
              type="checkbox"
              checked={personalize}
              disabled={busy || pending}
              onChange={(e) => {
                const use = e.target.checked;
                setPersonalize(use);
                if (!dirty.current.minutes)
                  setMinutes(use ? defaults.dailyMinutes : 30);
                if (!dirty.current.goal) setGoal(use ? defaults.goal : "");
              }}
            />{" "}
            使用已确认学习档案
          </label>
          <p>
            {personalize && defaults.profileVersion > 0
              ? `已填入学习档案 v${defaults.profileVersion}，本次修改优先。${defaults.explanation ?? ""}`
              : "按本次设置与产品默认值安排学习。"}
          </p>
        </div>
      ) : null}
      <form onSubmit={generate}>
        <fieldset disabled={busy || pending || defaultsLoading}>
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
                onChange={(e) => {
                  dirty.current.days = true;
                  setDays(Number(e.target.value));
                }}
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
                onChange={(e) => {
                  dirty.current.minutes = true;
                  setMinutes(Number(e.target.value));
                }}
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
              onChange={(e) => {
                dirty.current.goal = true;
                setGoal(e.target.value);
              }}
            />
          </label>
        </fieldset>
        {error ? (
          <>
            <ErrorBox message={error} />
            {!pending ? (
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => setDefaultsRevision((v) => v + 1)}
              >
                重新读取计划默认值
              </button>
            ) : null}
          </>
        ) : null}
        <button
          className="btn btn-black slim-submit"
          disabled={busy || defaultsLoading || !defaults || !picked.length}
        >
          {busy ? (
            <LoaderCircle size={16} className="spin" />
          ) : (
            <Sparkles size={16} />
          )}{" "}
          {pending ? "核对上次生成" : "生成我的学习计划"}
          <ArrowRight size={16} />
        </button>
      </form>
      <p className="cloud-field-hint slim-footnote">
        计划会保存到你的空间。AI
        {defaults?.chapterPlansEnabled
          ? "按章节选取原文片段整理概要，再安排每日目标；生成后会显示已处理和未覆盖内容。"
          : "依据资料整理重点，你可以随时调整节奏。长资料读取前部片段，生成后会明确标注。"}
      </p>
    </Modal>
  );
}
