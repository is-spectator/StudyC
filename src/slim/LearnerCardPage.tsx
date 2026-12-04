import { useEffect, useMemo, useState } from "react";
import { Clock3, Pencil, RefreshCw, Sprout } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { captureStorageSession } from "../lib/account-storage";
import { createLearnerApi, type Learner } from "./learner-api";
import KnowledgeMap from "./knowledge/KnowledgeMap";
import { useKnowledgeStatuses } from "./useKnowledgeStatuses";
import KnowledgePracticePanel from "./KnowledgePracticePanel";
import "./learner-card-page.css";

type Props = { revision: number; onEdit: () => void; onNavigate: (path:string)=>boolean };

function ageLabel(months: number): string {
  const years = Math.floor(months / 12), remainder = months % 12;
  return `${years} 岁${remainder ? ` ${remainder} 个月` : ""}`;
}

export default function LearnerCardPage({ revision, onEdit, onNavigate }: Props) {
  const knowledgeStatuses = useKnowledgeStatuses();
  const { request } = useAuth();
  const api = useMemo(() => createLearnerApi(request), [request]);
  const [learner, setLearner] = useState<Learner | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController(), current = captureStorageSession();
    setLoading(true); setError(""); setLearner(null);
    api.load(controller.signal).then(value => {
      if (!controller.signal.aborted && current()) setLearner(value);
    }).catch(reason => {
      if (!controller.signal.aborted && current()) setError(reason instanceof Error ? reason.message : "暂时没有读到学习卡，请重试。");
    }).finally(() => {
      if (!controller.signal.aborted && current()) setLoading(false);
    });
    return () => controller.abort();
  }, [api, revision, retry]);

  const fields = learner?.fields;
  const preference = fields?.presentationPreference;
  const hasNotes = !!(fields?.learningGoal || fields?.parentDescription);
  return <section className="learner-card-page" aria-labelledby="learner-card-title">
    <header className="learner-card-heading">
      <div><span className="learner-card-eyebrow">每个孩子，都有自己的学习路径</span><h1 id="learner-card-title">孩子学习卡</h1></div>
    </header>
    <section className="learner-card-profile" aria-label="孩子基本信息">
      <div className="learner-card-profile-row">
        <span className="learner-card-avatar" aria-hidden="true"><Sprout size={27} strokeWidth={1.4}/></span>
        <div className="learner-card-identity">
          <h2>{loading ? "正在读取学习卡…" : fields?.nickname || "孩子的学习档案"}</h2>
          {loading ? <p role="status">稍等一下，知识地图可以先看。</p> : error ? <p role="alert">{error}</p> : learner?.id ? <div className="learner-card-facts">
            {fields?.ageMonths !== null && fields?.ageMonths !== undefined ? <span>{ageLabel(fields.ageMonths)}</span> : null}
            {fields?.sessionMinutes ? <span><Clock3 size={13}/>每次约 {fields.sessionMinutes} 分钟</span> : null}
            {preference ? <span>{{ try_first: "喜欢先试一试", example_first: "喜欢先看例子", concise: "喜欢简短讲解" }[preference]}</span> : null}
            <span className="learner-card-parent-source">家长提供的信息</span>
          </div> : <p>记下孩子的年龄和学习习惯，让课程慢慢适合孩子。</p>}
        </div>
        {error ? <button className="learner-card-edit" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14}/>重新读取</button> : null}
        <button className="learner-card-edit" onClick={onEdit}><Pencil size={14}/>{learner && !learner.id ? "填写基本信息" : "编辑基本信息"}</button>
      </div>
      {hasNotes ? <details className="learner-card-notes"><summary>看看我记录的学习目标与观察</summary>
        {fields?.learningGoal ? <div><h3>学习目标</h3><p>{fields.learningGoal}</p></div> : null}
        {fields?.parentDescription ? <div><h3>我的观察</h3><p>{fields.parentDescription}</p></div> : null}
      </details> : null}
    </section>
    <KnowledgePracticePanel revision={revision} onEdit={onEdit} onNavigate={onNavigate}/>
    <KnowledgeMap {...knowledgeStatuses}/>
    <p className="learner-card-map-note">学习状态需要有效的学习与答题证据来验证。暂未验证的知识点显示「未知」，无需家长手动标记。</p>
  </section>;
}
