import { lazy, Suspense, useEffect, useState } from "react";
import { useAuth } from "../auth/AuthProvider.tsx";
import { captureStorageSession } from "../lib/account-storage.ts";
import { parseClassroomSession } from "./course-market-api.ts";
import { parseReviewedSession, REVIEWED_RUNTIME, type ReviewedSession } from "./reviewed-classroom-api.ts";
import type { CourseClassroomProps } from "./CourseClassroom.tsx";
const Legacy = lazy(() => import("./CourseClassroom.tsx"));
const Reviewed = lazy(() => import("./NativeOpenMaicClassroom.tsx"));
export default function ClassroomRouter(props: CourseClassroomProps) {
  const { request, user } = useAuth();
  return <Runtime key={`${user?.id}:${props.sessionId}`} {...props} request={request} />;
}
function Runtime({ request, ...props }: CourseClassroomProps & { request: ReturnType<typeof useAuth>["request"] }) {
  const [loaded, setLoaded] = useState<{ reviewed: ReviewedSession | null } | null>(null), [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession(); setError("");
    request<{ session: unknown }>(`/v1/study/classroom-sessions/${props.sessionId}`, { signal: controller.signal }).then(value => {
      if (!current() || controller.signal.aborted) return;
      const session = value?.session;
      if (session && typeof session === "object" && "runtime" in session && session.runtime === REVIEWED_RUNTIME) setLoaded({ reviewed: parseReviewedSession(session, props.sessionId) });
      else { parseClassroomSession(session, props.sessionId); setLoaded({ reviewed: null }); }
    }).catch(e => { if (current() && !controller.signal.aborted) setError(e instanceof Error ? e.message : "暂时无法读取课堂。"); });
    return () => controller.abort();
  }, [request, props.sessionId, retry]);
  if (error) return <section className="cm-alert" role="alert"><p>{error}</p><button className="btn" onClick={() => setRetry(v => v + 1)}>重新读取课堂</button></section>;
  return <Suspense fallback={<p role="status">正在打开课堂…</p>}>{loaded ? loaded.reviewed ? <Reviewed initial={loaded.reviewed} onNavigate={props.onNavigate} /> : <Legacy {...props} /> : <p role="status">正在找回你的课堂…</p>}</Suspense>;
}
