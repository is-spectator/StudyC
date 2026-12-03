import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import Modal from "./Modal";
type Fields = {
  goal: string;
  dailyMinutes: 15 | 30 | 45 | 60 | null;
  language: "zh-CN" | "en" | null;
  explanationStyle: "examples_first" | "steps_first" | "concise" | null;
};
type Memory = {
  enabled: boolean;
  epoch?: number;
  state?: "ready" | "resetting";
  sync?: "synced" | "pending" | "pending_retry" | "empty";
  reset?: { requestId: string; status: string } | null;
  candidates?: {
    id: string;
    field: keyof Fields;
    value: unknown;
    provenance: "explicit" | "inferred";
  }[];
};
const fieldNames: Record<keyof Fields, string> = {
  goal: "学习目标",
  dailyMinutes: "每天可用时间",
  language: "讲解语言",
  explanationStyle: "讲解方式",
};
const labels: Record<string, string> = {
  examples_first: "先举例，再解释",
  steps_first: "分步骤讲解",
  concise: "简洁说明重点",
  "zh-CN": "中文",
  en: "English",
};
type Profile = {
  version: number;
  fields: Fields;
  source: "user" | null;
  confirmed: boolean;
  updatedAt: string | null;
};
export default function LearningProfileDialog({
  onClose,
}: {
  onClose: () => void;
}) {
  const { request } = useAuth(),
    [profile, setProfile] = useState<Profile | null>(null),
    [memory, setMemory] = useState<Memory | null>(null),
    [confirmReset, setConfirmReset] = useState(false),
    [fields, setFields] = useState<Fields | null>(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [conflict, setConflict] = useState(false);
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const c = new AbortController();
    scope.current = c;
    setProfile(null);
    setFields(null);
    setMemory(null);
    setConfirmReset(false);
    resetRequest.current = null;
    void load(c.signal);
    return () => c.abort();
  }, [request]);
  useEffect(() => {
    if (
      !memory?.enabled ||
      (memory.state === "ready" &&
        ["synced", "empty"].includes(memory.sync ?? ""))
    )
      return;
    const timer = setInterval(() => {
      void refreshMemory(scope.current?.signal).catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [memory?.enabled, memory?.state, memory?.sync, request]);
  async function refreshMemory(signal = scope.current?.signal) {
    const r = await request<{ memory: Memory }>("/v1/study/learning-memory", {
      signal,
    });
    if (!signal?.aborted) {
      setMemory(r.memory);
      if (r.memory.state === "ready" && resetRequest.current) {
        resetRequest.current = null;
        const p = await request<{ profile: Profile }>(
          "/v1/study/learning-profile",
          { signal },
        );
        if (!signal?.aborted) {
          setProfile(p.profile);
          setFields(p.profile.fields);
          setNotice("学习记忆已清空。资料、历史聊天和计划进度已保留。");
        }
      }
    }
    return r.memory;
  }
  async function actCandidate(id: string, decision: "confirm" | "reject") {
    if (busy || !profile) return;
    const signal = scope.current?.signal;
    setBusy(true);
    setError("");
    try {
      await request("/v1/study/learning-memory/candidates/" + id, {
        method: "POST",
        body: { decision, expectedVersion: profile.version },
        signal,
      });
      await load(signal);
    } catch (e) {
      if (!signal?.aborted)
        setError(e instanceof Error ? e.message : "偏好操作暂时无法确认。");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  const resetRequest = useRef<{
    requestId: string;
    expectedEpoch: number;
  } | null>(null);
  async function clearMemory() {
    if (busy || !memory?.epoch) return;
    const signal = scope.current?.signal;
    setBusy(true);
    setError("");
    resetRequest.current ??= {
      requestId: crypto.randomUUID(),
      expectedEpoch: memory.epoch,
    };
    try {
      const r = await request<{ memory: Memory }>(
        "/v1/study/learning-memory/reset",
        {
          method: "POST",
          body: resetRequest.current,
          signal,
          timeoutMs: 90000,
        },
      );
      if (!signal?.aborted) {
        setMemory(r.memory);
        setConfirmReset(false);
        if (r.memory.state === "ready") {
          resetRequest.current = null;
          await load(signal);
          setNotice("学习记忆已清空。资料、历史聊天和计划进度已保留。");
        } else {
          setFields(null);
          setProfile(null);
          setNotice("正在清空学习记忆，完成前暂停使用旧偏好。");
        }
      }
    } catch (e) {
      if (!signal?.aborted)
        setError(
          e instanceof Error ? e.message : "清空结果暂时无法确认，请核对状态。",
        );
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  async function load(signal = scope.current?.signal) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await refreshMemory(signal).catch(() => {});
      const r = await request<{ profile: Profile }>(
        "/v1/study/learning-profile",
        { signal },
      );
      if (!signal?.aborted) {
        setProfile(r.profile);
        setFields(r.profile.fields);
        setConflict(false);
      }
    } catch (e) {
      if (!signal?.aborted)
        setError(e instanceof Error ? e.message : "档案读取失败，请重试。");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !profile || !fields) return;
    const signal = scope.current?.signal;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await request<{ profile: Profile }>(
        "/v1/study/learning-profile",
        {
          method: "PATCH",
          body: { expectedVersion: profile.version, fields },
          signal,
        },
      );
      if (!signal?.aborted) {
        setProfile(r.profile);
        setFields(r.profile.fields);
        await refreshMemory(signal);
        setNotice("学习档案已保存。");
        setConflict(false);
      }
    } catch (e) {
      if (!signal?.aborted) {
        setError(
          e instanceof Error
            ? e.message
            : "保存结果暂时无法确认，请重新读取核对。",
        );
        setConflict(e instanceof AuthApiError && e.code === "version_conflict");
      }
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  return (
    <Modal title="学习档案" onClose={onClose}>
      <p className="cloud-field-hint">
        记下你的目标和学习习惯。这里的内容由你确认，随时可以修改。
      </p>
      {busy && !profile ? <p role="status">正在读取学习档案…</p> : null}
      {fields ? (
        <form onSubmit={save}>
          <fieldset disabled={busy || memory?.state === "resetting"}>
            <label>
              学习目标
              <textarea
                aria-label="学习目标"
                value={fields.goal}
                maxLength={1000}
                rows={3}
                placeholder="例如：先理解基础概念，再尝试独立解释"
                onChange={(e) => setFields({ ...fields, goal: e.target.value })}
              />
            </label>
            <div className="form-grid">
              <label>
                每天可用时间
                <select
                  aria-label="每天可用时间"
                  value={fields.dailyMinutes ?? ""}
                  onChange={(e) =>
                    setFields({
                      ...fields,
                      dailyMinutes: e.target.value
                        ? (Number(e.target.value) as Fields["dailyMinutes"])
                        : null,
                    })
                  }
                >
                  <option value="">暂未设置</option>
                  {[15, 30, 45, 60].map((n) => (
                    <option key={n} value={n}>
                      {n} 分钟
                    </option>
                  ))}
                </select>
              </label>
              <label>
                讲解语言
                <select
                  aria-label="讲解语言"
                  value={fields.language ?? ""}
                  onChange={(e) =>
                    setFields({
                      ...fields,
                      language: (e.target.value as Fields["language"]) || null,
                    })
                  }
                >
                  <option value="">暂未设置</option>
                  <option value="zh-CN">中文</option>
                  <option value="en">English</option>
                </select>
              </label>
            </div>
            <label>
              讲解方式
              <select
                aria-label="讲解方式"
                value={fields.explanationStyle ?? ""}
                onChange={(e) =>
                  setFields({
                    ...fields,
                    explanationStyle:
                      (e.target.value as Fields["explanationStyle"]) || null,
                  })
                }
              >
                <option value="">暂未设置</option>
                <option value="examples_first">先举例，再解释</option>
                <option value="steps_first">分步骤讲解</option>
                <option value="concise">简洁说明重点</option>
              </select>
            </label>
            <button
              className="btn btn-black slim-submit"
              disabled={busy || conflict}
            >
              {busy ? "正在保存…" : "保存学习档案"}
            </button>
          </fieldset>
        </form>
      ) : null}
      {memory?.enabled ? (
        <section aria-label="学习记忆" className="slim-memory-controls">
          <p role="status" className="cloud-field-hint">
            {memory.state === "resetting"
              ? "正在清空并准备新的学习上下文…"
              : memory.sync === "synced"
                ? "学习偏好已同步"
                : memory.sync === "pending_retry"
                  ? "档案已保存，运行时副本待重试同步"
                  : memory.sync === "pending"
                    ? "档案已保存，正在同步学习偏好…"
                    : "尚无已确认学习偏好"}
          </p>
          {memory.state === "resetting" ? (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void refreshMemory().then((m) => {
                  if (m.state === "ready") void load();
                })
              }
            >
              核对清空状态
            </button>
          ) : null}
          {memory.candidates?.length ? (
            <div>
              <h3>待你确认的偏好</h3>
              {memory.candidates.map((c) => (
                <div key={c.id} className="cloud-field-hint">
                  <p>
                    {c.provenance === "inferred"
                      ? "AI 推测，尚未生效"
                      : "从你本次表达提取，尚未生效"}
                    ：{fieldNames[c.field]} ·{" "}
                    {labels[String(c.value)] ?? String(c.value)}
                    {c.field === "dailyMinutes" ? " 分钟" : ""}
                  </p>
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => void actCandidate(c.id, "confirm")}
                  >
                    确认这项偏好
                  </button>{" "}
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => void actCandidate(c.id, "reject")}
                  >
                    不采用
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <p className="cloud-field-hint">
            清空全部学习记忆会移除学习档案、偏好候选和 AI
            可用的个人记忆。资料、可阅读的历史聊天、计划及完成记录会保留，旧请求需要重新发起。
          </p>
          {confirmReset ? (
            <div role="group" aria-label="确认清空学习记忆">
              <p>确定清空全部学习记忆？清空后可重新设置偏好。</p>
              <button
                className="btn btn-black"
                disabled={busy}
                onClick={() => void clearMemory()}
              >
                确定清空全部学习记忆
              </button>{" "}
              <button
                className="btn"
                disabled={busy}
                onClick={() => setConfirmReset(false)}
              >
                保留学习记忆
              </button>
            </div>
          ) : (
            <button
              className="btn"
              disabled={busy || memory.state === "resetting"}
              onClick={() => setConfirmReset(true)}
            >
              清空全部学习记忆
            </button>
          )}
        </section>
      ) : null}
      {error ? (
        <div className="cloud-error" role="alert">
          <p>{error}</p>
          <button className="btn" disabled={busy} onClick={() => void load()}>
            重新读取档案
          </button>
        </div>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {profile ? (
        <p className="cloud-field-hint slim-footnote">
          {profile.confirmed ? "由你确认的学习偏好" : "尚未确认学习偏好"}
          。这些偏好不会自动标记学习进度。
        </p>
      ) : null}
    </Modal>
  );
}
