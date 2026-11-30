import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  MessageCircle,
  Plus,
  RefreshCw,
  Square,
} from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import type { MaterialSummary } from "../study/api";
import { errorText, jobError, type Citation, type Source } from "./model";
import Modal from "./Modal";
type AnswerJob = {
  id: string;
  status: string;
  errorCode: string | null;
  attemptCount: number;
  result: {
    answer: string;
    citations: Citation[];
    insufficientEvidence: boolean;
  } | null;
  inputSnapshot?: { sources: Source[] };
};
type Turn = { id: string; question: string; jobId: string; job: AnswerJob };
type Intent = {
  thread: string;
  body: {
    clientRequestId: string;
    question: string;
    language: "zh-CN";
    sources: { materialId: string; version: number }[];
  };
};
export default function SlimChat({
  space,
  materials,
  thread,
  onThread,
  seed,
}: {
  space: string;
  materials: MaterialSummary[];
  thread?: string;
  onThread: (id: string | undefined) => void;
  seed?: { id: string; question: string; sourceId?: string };
}) {
  const auth = useAuth(),
    root = `/v1/study/sets/${space}/chat/threads`;
  const [turns, setTurns] = useState<Turn[]>([]),
    [question, setQuestion] = useState(""),
    [selected, setSelected] = useState<string[]>(() =>
      materials.slice(0, 5).map((s) => s.id),
    ),
    [showSources, setShowSources] = useState(false),
    [threads, setThreads] = useState<{ id: string; title: string }[]>([]),
    [showHistory, setShowHistory] = useState(false),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [streamText, setStreamText] = useState(""),
    [citation, setCitation] = useState<{
      quote: Citation;
      source?: Source;
    } | null>(null),
    [pending, setPending] = useState<Intent | null>(null);
  const scope = useRef(new AbortController()),
    ownThread = useRef<string | null>(null),
    intent = useRef<Intent | null>(null),
    creating = useRef<string | null>(null),
    lock = useRef(false),
    bottom = useRef<HTMLDivElement>(null),
    questionRef = useRef(question);
  questionRef.current = question;
  useEffect(() => {
    const c = new AbortController();
    scope.current = c;
    return () => c.abort();
  }, []);
  useEffect(() => {
    if (!seed) return;
    if (questionRef.current.trim() && !confirm("替换当前还没发送的问题？"))
      return;
    setQuestion(seed.question);
    if (seed.sourceId) setSelected([seed.sourceId]);
  }, [seed?.id]);
  useEffect(() => {
    if (!selected.length && materials.length)
      setSelected(materials.slice(0, 5).map((s) => s.id));
  }, [materials]);
  useEffect(() => {
    const prevent = (e: BeforeUnloadEvent) => {
      if (intent.current || lock.current || questionRef.current.trim()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, []);
  useEffect(() => {
    const c = new AbortController();
    setError("");
    setLoading(true);
    setStreamText("");
    if (ownThread.current === thread) {
      ownThread.current = null;
      setLoading(false);
      return () => c.abort();
    }
    void Promise.all([
      auth.request<{ items: { id: string; title: string }[] }>(root, {
        signal: c.signal,
      }),
      thread
        ? auth.request<{ turns: Turn[] }>(root + "/" + thread, {
            signal: c.signal,
          })
        : Promise.resolve({ turns: [] }),
    ])
      .then(([list, detail]) => {
        if (!c.signal.aborted) {
          setThreads(list.items);
          setTurns(detail.turns);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [root, thread, auth.request, revision]);
  const running = turns.find((t) =>
    ["queued", "running"].includes(t.job.status),
  );
  useEffect(() => {
    if (!running || !thread || loading) return;
    const c = new AbortController();
    setStreamText("");
    void auth
      .request<void>(`${root}/${thread}/messages/${running.id}/events`, {
        signal: c.signal,
        onEvent: (event) => {
          if (c.signal.aborted) return;
          const d = event.data as { text?: string; job?: AnswerJob };
          if (event.event === "progress" && typeof d.text === "string")
            setStreamText(d.text);
          if (d.job && d.job.id === running.jobId) {
            setTurns((old) =>
              old.map((t) => (t.id === running.id ? { ...t, job: d.job! } : t)),
            );
            if (!["queued", "running"].includes(d.job.status))
              setStreamText("");
          }
        },
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      });
    return () => c.abort();
  }, [running?.id, thread, root, loading, revision, auth.request]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [turns.length, streamText]);
  async function send() {
    if (
      lock.current ||
      running ||
      (!question.trim() && !intent.current) ||
      !selected.length
    )
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    const signal = scope.current.signal;
    try {
      let activeThread = thread;
      if (!activeThread) {
        creating.current ??= crypto.randomUUID();
        const value = await auth.request<{ thread: { id: string } }>(root, {
          method: "POST",
          body: {
            clientRequestId: creating.current,
            title: question.trim().slice(0, 100) || "资料问答",
          },
          signal,
        });
        if (signal.aborted) return;
        activeThread = value.thread.id;
        ownThread.current = activeThread;
        creating.current = null;
        onThread(activeThread);
      }
      intent.current ??= {
        thread: activeThread,
        body: {
          clientRequestId: crypto.randomUUID(),
          question: question.trim(),
          language: "zh-CN",
          sources: materials
            .filter((s) => selected.includes(s.id))
            .map((s) => ({ materialId: s.id, version: s.version })),
        },
      };
      setPending(intent.current);
      const value = await auth.request<{ turn: Turn }>(
        `${root}/${intent.current.thread}/messages`,
        { method: "POST", body: intent.current.body, signal },
      );
      if (signal.aborted) return;
      setTurns((old) => [
        ...old.filter((t) => t.id !== value.turn.id),
        value.turn,
      ]);
      intent.current = null;
      setPending(null);
      setQuestion("");
    } catch (e) {
      if (!signal.aborted) {
        if (
          e instanceof AuthApiError &&
          [400, 403, 404, 409, 413, 422, 429].includes(e.status)
        ) {
          intent.current = null;
          setPending(null);
        }
        setError(errorText(e));
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const actionIntent = useRef<{ turnId: string; requestId: string } | null>(
    null,
  );
  async function action(turn: Turn, kind: "stop" | "retry") {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (kind === "retry" && actionIntent.current?.turnId !== turn.id)
        actionIntent.current = {
          turnId: turn.id,
          requestId: crypto.randomUUID(),
        };
      const value = await auth.request<{ turn: Turn }>(
        `${root}/${thread}/messages/${turn.id}/${kind}`,
        {
          method: "POST",
          body:
            kind === "retry"
              ? { clientRequestId: actionIntent.current!.requestId }
              : {},
          signal: scope.current.signal,
        },
      );
      if (!scope.current.signal.aborted) {
        setTurns((old) => old.map((t) => (t.id === turn.id ? value.turn : t)));
        actionIntent.current = null;
        setRevision((v) => v + 1);
      }
    } catch (e) {
      if (!scope.current.signal.aborted) setError(errorText(e));
    } finally {
      lock.current = false;
      if (!scope.current.signal.aborted) setBusy(false);
    }
  }
  function changeThread(id?: string) {
    if (busy || pending || running) return;
    if (question.trim() && !confirm("离开还没有发送的问题？")) return;
    setQuestion("");
    setShowHistory(false);
    onThread(id);
  }
  return (
    <section className="slim-chat">
      <header className="chat-head">
        <div className="chat-label">
          <span className="c-avatar small">C</span>
          <div>
            <strong>小C</strong>
            <small>你的资料学习助手</small>
          </div>
        </div>
        <div>
          <button
            className="icon-button"
            aria-label="对话历史"
            disabled={busy || !!pending || !!running}
            onClick={() => setShowHistory((v) => !v)}
          >
            <MessageCircle size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="新对话"
            disabled={busy || !!pending || !!running}
            onClick={() => changeThread()}
          >
            <Plus size={18} />
          </button>
        </div>
      </header>
      {showHistory ? (
        <div className="chat-history">
          <strong>最近的对话</strong>
          {threads.map((t) => (
            <button key={t.id} onClick={() => changeThread(t.id)}>
              {t.title}
            </button>
          ))}
          {!threads.length ? <p>还没有对话，问一个问题吧。</p> : null}
        </div>
      ) : null}
      <div className="chat-body">
        {loading ? (
          <p className="muted">正在找回对话…</p>
        ) : !turns.length ? (
          <div className="chat-welcome">
            <span className="c-avatar">
              C<span>✳</span>
            </span>
            <p className="eyebrow">A LITTLE HELP, A LOT OF CLARITY</p>
            <h2>
              卡住的地方，
              <br />
              一起想明白。
            </h2>
            <p>
              我会根据你选的资料回答，
              <br />
              也可以帮你拆解今天的学习任务。
            </p>
            {["帮我梳理这份资料的重点", "先问我一个问题，检查我的理解"].map(
              (q) => (
                <button key={q} onClick={() => setQuestion(q)}>
                  <BookOpen size={14} />
                  {q}
                  <ArrowUp size={13} />
                </button>
              ),
            )}
          </div>
        ) : null}
        {turns.map((turn, index) => (
          <article className="chat-turn" key={turn.id}>
            <p className="user-bubble">{turn.question}</p>
            <div className="ai-bubble">
              <span className="c-avatar tiny">C</span>
              <div>
                {turn.job.status === "succeeded" && turn.job.result ? (
                  <>
                    <p>{turn.job.result.answer}</p>
                    <div className="citation-chips">
                      {turn.job.result.citations.map((c, i) => (
                        <button
                          key={i}
                          onClick={() =>
                            setCitation({
                              quote: c,
                              source: turn.job.inputSnapshot?.sources.find(
                                (s) => s.sourceId === c.sourceId,
                              ),
                            })
                          }
                        >
                          <BookOpen size={12} />
                          {i + 1} · 查看依据
                        </button>
                      ))}
                    </div>
                    {turn.job.inputSnapshot?.sources.some((s) => s.coverage) ? (
                      <small>回答依据资料前部片段，展开引用可核对。</small>
                    ) : null}
                  </>
                ) : ["queued", "running"].includes(turn.job.status) ? (
                  <>
                    <p>{streamText || "正在阅读资料，想一想…"}</p>
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => void action(turn, "stop")}
                    >
                      <Square size={12} />
                      停止生成
                    </button>
                  </>
                ) : (
                  <>
                    <p>
                      {turn.job.status === "cancelled"
                        ? "已停止这次回答。"
                        : jobError(turn.job.errorCode)}
                    </p>
                    {index === turns.length - 1 && turn.job.attemptCount < 3 ? (
                      <button
                        className="text-button"
                        disabled={busy || !!running}
                        onClick={() => void action(turn, "retry")}
                      >
                        <RefreshCw size={13} />
                        重试回答
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </article>
        ))}
        <div ref={bottom} />
      </div>
      {error ? (
        <div className="chat-error" role="alert">
          {error}
          <button
            onClick={() => (pending ? void send() : setRevision((v) => v + 1))}
            disabled={busy}
          >
            {pending ? "核对上次提问" : "重新连接"}
          </button>
        </div>
      ) : null}
      <div className="chat-composer">
        {showSources ? (
          <div className="chat-source-list">
            {materials.map((m) => (
              <label key={m.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(m.id)}
                  disabled={
                    busy ||
                    !!running ||
                    !!pending ||
                    (!selected.includes(m.id) && selected.length >= 5)
                  }
                  onChange={(e) =>
                    setSelected((old) =>
                      e.target.checked
                        ? [...old, m.id]
                        : old.filter((id) => id !== m.id),
                    )
                  }
                />
                {m.title}
              </label>
            ))}
          </div>
        ) : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            aria-label="向小C提问"
            placeholder="哪里没想明白？"
            rows={2}
            value={question}
            maxLength={2000}
            disabled={busy || !!running || !!pending}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <footer>
            <button
              type="button"
              className="text-button"
              aria-expanded={showSources}
              onClick={() => setShowSources((v) => !v)}
            >
              <BookOpen size={14} />
              {selected.length} 份资料
              <ChevronDown size={12} />
            </button>
            <button
              className="send-button"
              type="submit"
              aria-label="发送问题"
              disabled={
                busy ||
                !!running ||
                !!pending ||
                !question.trim() ||
                !selected.length
              }
            >
              <ArrowUp size={19} />
            </button>
          </footer>
        </form>
        <p>基于资料回答，也请保留自己的判断。</p>
      </div>
      {citation ? (
        <Modal
          title={citation.source?.title ?? "资料依据"}
          onClose={() => setCitation(null)}
        >
          <blockquote className="source-quote">
            {citation.quote.quote}
          </blockquote>
          <p className="muted">
            保存时的资料版本 {citation.quote.version}
            {citation.quote.page ? " · 第 " + citation.quote.page + " 页" : ""}
          </p>
        </Modal>
      ) : null}
    </section>
  );
}
