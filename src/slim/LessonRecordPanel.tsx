import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { createLessonApi, type LessonRecord } from "./lesson-api";
import { lessonPath } from "./lesson-route";
import { reviewedCoursePath } from "./reviewed-course-route";
import { adultHelpLabels } from "./LessonAnswerEditor";
import { lessonEventLabel } from "./lesson-presentation";

const independence = { I: "本题无已知数学提示", P: "接受方法提示后", E: "答案或示范暴露后", unknown: "帮助或交付情况尚未确认" };
export default function LessonRecordPanel({ studySetId, sessionId, onNavigate }: { studySetId: string; sessionId: string; onNavigate: (path: string) => boolean }) {
  const { request } = useAuth(), api = useMemo(() => createLessonApi(request, studySetId), [request, studySetId]);
  const [record, setRecord] = useState<LessonRecord | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError("");
    void api.record(sessionId, controller.signal).then((value) => { if (!controller.signal.aborted) setRecord(value); }).catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "暂时无法读取本次记录。"); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, sessionId, revision]);
  return <section className="lesson-record"><header className="lesson-header"><div><span className="cloud-field-hint">家长查看</span><h1>本次原始记录</h1></div><div className="lesson-action-row"><button className="btn" onClick={() => onNavigate(lessonPath(studySetId, sessionId))}>返回课堂</button>{record ? <button className="btn" onClick={() => onNavigate(reviewedCoursePath(studySetId, record.session.courseId))}>返回课程预览</button> : null}</div></header>
    <p>这里只呈现本次作答、修改与实际帮助。它不是掌握度报告；首次回答不会被之后订正覆盖。</p>
    {loading ? <p role="status">正在读取课堂记录…</p> : null}{error ? <div className="cloud-error" role="alert"><p>{error}</p><button className="btn" onClick={() => setRevision((value) => value + 1)}>重新读取记录</button></div> : null}
    {record ? <><p className="cloud-field-hint">{record.session.status === "completed" ? "本次课堂已结束" : record.session.status === "paused" ? "课堂已暂停" : "课堂进行中"} · 课程内容版本 {record.session.courseVersion} · 建课学习卡版本 {record.session.learnerCardVersion}</p>
      <h2>真实作答与订正</h2>{record.attempts.length ? record.attempts.map((attempt) => <article className="lesson-record-attempt" key={attempt.id}><h3>{attempt.questionId} · {attempt.first ? "第一次回答" : `第 ${attempt.number} 次记录`}</h3><p>记录时间：{new Date(attempt.submittedAt).toLocaleString("zh-CN")}</p><p>线段记录：{attempt.response.pairs.map((pair) => `${pair.from}${pair.to}`).join("、") || "未留下端点对过程"}</p><p>填写的总数：{attempt.response.total ?? "未填写"}</p>{attempt.response.endpointIds.length ? <p>选作两端：{attempt.response.endpointIds.join("、")}</p> : null}{attempt.response.betweenIds.length ? <p>选作中间位置：{attempt.response.betweenIds.join("、")}</p> : null}{attempt.response.choice ? <p>孩子判断：{attempt.response.choice === "same" ? "同一条线段" : "两条不同线段"}</p> : null}{attempt.response.groupCounts.length ? <p>分组记录：{attempt.response.groupCounts.map((group) => `${group.startId} 组 ${group.count ?? "未填"}`).join("；")}</p> : null}{attempt.response.text ? <p className="lesson-prewrap">原话/文字：{attempt.response.text}</p> : null}<p>成人帮助：{adultHelpLabels[attempt.helpSnapshot.adultHelp]}</p><p>本题记录背景：{independence[attempt.helpSnapshot.independence]}{attempt.helpSnapshot.pendingDelivery ? "；有帮助交付尚待核对" : ""}{attempt.helpSnapshot.priorQuestionSeen ? "；这道题此前出现过" : ""}</p>
        {attempt.response.pairEvents.length ? <details><summary>查看选择与移除的原始顺序</summary><ol>{attempt.response.pairEvents.map((event, index) => <li key={index}>{event.kind === "add" ? "添加" : "移除"} {event.from}{event.to}</li>)}</ol></details> : null}
      </article>) : <p>还没有提交作答。暂停或未作答不会自动记成答错。</p>}
      <details className="lesson-attempts"><summary>查看课堂活动顺序</summary><ol>{record.events.map((event) => <li key={event.id}>{event.questionId ? `${event.questionId} · ` : ""}{lessonEventLabel(event.kind)} · {new Date(event.createdAt).toLocaleString("zh-CN")}{event.kind === "adult_help_reported" && typeof event.data.adultHelp === "string" && Object.hasOwn(adultHelpLabels, event.data.adultHelp) ? <p>家长报告：{adultHelpLabels[event.data.adultHelp as keyof typeof adultHelpLabels]}</p> : null}{typeof event.data.text === "string" ? <p className="lesson-prewrap">{event.data.text}</p> : null}</li>)}</ol></details>
    </> : null}
  </section>;
}
