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
    [fields, setFields] = useState<Fields | null>(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [conflict, setConflict] = useState(false);
  const scope = useRef<AbortController | null>(null);
  useEffect(() => {
    const c = new AbortController();
    scope.current = c;
    void load(c.signal);
    return () => c.abort();
  }, [request]);
  async function load(signal = scope.current?.signal) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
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
          <fieldset disabled={busy}>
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
