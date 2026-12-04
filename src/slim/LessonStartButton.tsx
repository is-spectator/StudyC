import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import { createLessonApi } from "./lesson-api";
import { clearStartLessonIntent, readStartLessonIntent } from "./lesson-local";
import { lessonPath, lessonSetupPath } from "./lesson-route";
import { clearAdaptiveStart, readAdaptiveStart, saveAdaptiveStart, saveLessonSetupContext, type AdaptiveStartInput } from "./preparation-local";
import type { AdaptivePlan } from "./adaptive-plan";
import { adultAvailabilityLabels, type AdultAvailability } from "./preparation-settings";

export default function LessonStartButton({ studySetId, courseId, onNavigate, preparationId, adaptivePlan }: { studySetId: string; courseId: string; onNavigate: (path: string) => boolean; preparationId?: string; adaptivePlan?: AdaptivePlan }) {
  const { request } = useAuth(), api = useMemo(() => createLessonApi(request, studySetId), [request, studySetId]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [pending, setPending] = useState<AdaptiveStartInput | null>(() => readAdaptiveStart(studySetId, courseId) ?? readStartLessonIntent(courseId));
  const [adult, setAdult] = useState<AdultAvailability | "">(pending?.adultAvailability ?? "");
  const input = useRef<AdaptiveStartInput | null>(pending), lock = useRef(false);
  const scope = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); scope.current = controller; return () => controller.abort(); }, [api, courseId]);
  async function start() {
    if (lock.current) return;
    if (preparationId && adaptivePlan) {
      if (!saveLessonSetupContext({ schema: 1, setId: studySetId, courseId, preparationId, adultRequired: adaptivePlan.startGate.adultRequired, childChoice: { presentationPreference: adaptivePlan.presentation.preference, expressionPreference: adaptivePlan.presentation.expressionPreference } })) { setError("暂时无法保留交接选择，请保持页面打开，释放浏览器存储后再试。"); return; }
      onNavigate(lessonSetupPath(studySetId, courseId)); return;
    }
    input.current ??= { clientRequestId: crypto.randomUUID(), expectedCourseVersion: 1, ...(adult ? { adultAvailability: adult } : {}) };
    if (!saveAdaptiveStart(studySetId, courseId, input.current)) { setError("原开课请求暂时未能保存在本机，尚未发送；请先核对或释放浏览器存储。"); return; }
    lock.current = true; setBusy(true); setError(""); setPending(input.current);
    try {
      const result = await api.start(courseId, input.current, scope.current?.signal);
      if (scope.current?.signal.aborted) return;
      clearStartLessonIntent(courseId); clearAdaptiveStart(studySetId, courseId, input.current); input.current = null; setPending(null);
      onNavigate(lessonPath(studySetId, result.session.id));
    } catch (cause) { if (!scope.current?.signal.aborted) {
      setError(cause instanceof Error ? cause.message : "暂时没有打开课堂，请按原请求重试。");
      if (cause instanceof AuthApiError && [400, 403, 404, 409, 422].includes(cause.status) && cause.code !== "account_mismatch") { clearStartLessonIntent(courseId); clearAdaptiveStart(studySetId, courseId, input.current!); input.current = null; setPending(null); }
    } }
    finally { lock.current = false; if (!scope.current?.signal.aborted) setBusy(false); }
  }
  return <div className="lesson-start"><p>{adaptivePlan ? "交给孩子后先选择先试或先看、指图或文字；然后才显示第一项任务。已有课堂会继续原进度。" : "进入孩子的专注课堂：一次一题，可暂停保存。若已有未完成课堂，将继续原来的进度。"}</p>{adaptivePlan && !adaptivePlan.startGate.canStart ? <p className="reviewed-course-note">{adaptivePlan.startGate.reason} 开始前可以重新确认今天的陪伴情况。</p> : null}{!adaptivePlan ? <label>现在能陪孩子到哪里？（需要读题时请确认）<select aria-label="现在能陪孩子到哪里？（需要读题时请确认）" value={adult} disabled={busy || !!pending} onChange={(event) => setAdult(event.target.value as AdultAvailability | "")}><option value="">沿用原流程，暂不确认</option>{Object.entries(adultAvailabilityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label> : null}{pending && !adaptivePlan ? <p className="cloud-field-hint">原开课请求需要先核对，陪伴选择暂时锁住；结果明确后才能修改请求。</p> : null}<button className="btn btn-black" disabled={busy} onClick={() => void start()}>{busy ? "正在打开课堂…" : adaptivePlan ? "交给孩子，选择怎样开始" : pending ? "按原请求重试打开课堂" : "开始或继续上课"}</button>{error ? <div className="cloud-error" role="alert"><p>{error}</p>{!adaptivePlan ? <p>{pending ? "原请求已保留，重试不会另开一份未完成课堂。" : "如果孩子需要读题，请确认有人能陪完，再重新打开；已有记录不会覆盖。"}</p> : null}</div> : null}</div>;
}
