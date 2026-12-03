import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { createLessonApi } from "./lesson-api";
import { clearStartLessonIntent, startLessonIntent } from "./lesson-local";
import { lessonPath } from "./lesson-route";

export default function LessonStartButton({ studySetId, courseId, onNavigate }: { studySetId: string; courseId: string; onNavigate: (path: string) => boolean }) {
  const { request } = useAuth(), api = useMemo(() => createLessonApi(request, studySetId), [request, studySetId]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const input = useRef<ReturnType<typeof startLessonIntent> | null>(null), lock = useRef(false);
  const scope = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); scope.current = controller; return () => controller.abort(); }, [api, courseId]);
  async function start() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(""); input.current ??= startLessonIntent(courseId);
    try {
      const result = await api.start(courseId, input.current, scope.current?.signal);
      if (scope.current?.signal.aborted) return;
      clearStartLessonIntent(courseId); input.current = null;
      onNavigate(lessonPath(studySetId, result.session.id));
    } catch (cause) { if (!scope.current?.signal.aborted) setError(cause instanceof Error ? cause.message : "暂时没有打开课堂，请按原请求重试。"); }
    finally { lock.current = false; if (!scope.current?.signal.aborted) setBusy(false); }
  }
  return <div className="lesson-start"><p>进入孩子的专注课堂：一次一题，可暂停保存。若已有未完成课堂，将继续原来的进度。</p><button className="btn btn-black" disabled={busy} onClick={() => void start()}>{busy ? "正在打开课堂…" : error ? "按原请求重试打开课堂" : "开始或继续上课"}</button>{error ? <div className="cloud-error" role="alert"><p>{error}</p><p>原请求已保留，重试不会另开一份未完成课堂。</p></div> : null}</div>;
}
