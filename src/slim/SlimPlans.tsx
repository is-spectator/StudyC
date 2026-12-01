import { useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, Route } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import PlansPanel from "../study/plans/PlansPanel";
import { studySetPath } from "../study/routes";
import type { MaterialSummary } from "../study/api";
import { GenerateDialog } from "./Dialogs";
import { errorText, jobError, type Build } from "./model";

export default function SlimPlans({
  studySetId,
  materials,
  path,
  onNavigate,
}: {
  studySetId: string;
  materials: MaterialSummary[];
  path: string;
  onNavigate: (path: string) => boolean;
}) {
  const auth = useAuth(),
    root = `/v1/study/sets/${studySetId}`,
    base = studySetPath(studySetId) + "/study-plan";
  const [generate, setGenerate] = useState(false),
    [build, setBuild] = useState<Build | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false);
  const [unfinished, setUnfinished] = useState<Build | null>(null);
  const [savedBuilds, setSavedBuilds] = useState<Build[]>([]);
  const request = useRef<string | null>(null),
    job = new URLSearchParams(path.split("?")[1]).get("slimJob");
  useEffect(() => {
    if (job) return;
    const c = new AbortController();
    void auth
      .request<{ items: Build[] }>(root + "/slim-plans", { signal: c.signal })
      .then((result) => {
        if (!c.signal.aborted) {
          setSavedBuilds(result.items);
          setError("");
          setUnfinished(
            result.items.find(
              (b) =>
                !b.planId &&
                [
                  "queued",
                  "running",
                  "succeeded",
                  "failed",
                  "interrupted",
                ].includes(b.job.status),
            ) ?? null,
          );
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorText(e));
      });
    return () => c.abort();
  }, [auth.request, root, job, revision]);
  useEffect(() => {
    if (!job) {
      setBuild(null);
      setError("");
      return;
    }
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await auth.request<{ build: Build }>(
          root + "/slim-plans/" + job,
          { signal: c.signal },
        );
        if (c.signal.aborted) return;
        setBuild(result.build);
        setError("");
        const current = result.build;
        if (current.job.status === "succeeded") {
          const saved = current.planId
            ? current
            : (
                await auth.request<{ build: Build }>(
                  root + "/slim-plans/" + job + "/save",
                  { method: "POST", body: {}, signal: c.signal },
                )
              ).build;
          if (!c.signal.aborted && saved.planId)
            onNavigate(base + "?planId=" + saved.planId);
        } else if (["queued", "running"].includes(current.job.status))
          timer = setTimeout(() => void load(), 1500);
      } catch (e) {
        if (!c.signal.aborted) setError(errorText(e));
      }
    };
    void load();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [auth.request, root, job, revision, onNavigate, base]);
  const selectedPlan = new URLSearchParams(path.split("?")[1]).get("planId"),
    selectedBuild = savedBuilds.find((b) => b.planId === selectedPlan);
  async function action(kind: "retry" | "cancel") {
    if (!build || busy) return;
    setBusy(true);
    setError("");
    if (kind === "retry") request.current ??= crypto.randomUUID();
    try {
      await auth.request(root + "/generations/" + build.id + "/" + kind, {
        method: "POST",
        body: kind === "retry" ? { clientRequestId: request.current } : {},
      });
      request.current = null;
      setRevision((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {!job && error ? (
        <div className="cloud-error" role="alert">
          <p>{error}</p>
          <button className="btn" onClick={() => setRevision((v) => v + 1)}>
            重新读取生成任务
          </button>
        </div>
      ) : null}
      {!job && unfinished ? (
        <div className="cloud-archive-note">
          <p>有一项学习计划尚未完成保存。</p>
          <button
            className="btn"
            onClick={() => onNavigate(base + "?slimJob=" + unfinished.id)}
          >
            查看生成任务
          </button>
        </div>
      ) : null}
      {job ? (
        <div className="study-plans-page">
          <header className="study-plans-heading">
            <span className="study-plans-mark">
              <Route size={25} />
            </span>
            <h1>学习计划</h1>
            <button className="btn" onClick={() => onNavigate(base)}>
              全部计划
            </button>
          </header>
          {error ? (
            <div className="cloud-error" role="alert">
              <p>{error}</p>
              <button className="btn" onClick={() => setRevision((v) => v + 1)}>
                <RefreshCw size={14} />
                重新读取
              </button>
            </div>
          ) : null}
          {!build ||
          ["queued", "running", "succeeded"].includes(build.job.status) ? (
            <div className="cloud-empty">
              <LoaderCircle className="study-auth-spinner" size={28} />
              <h2>
                {build?.job.status === "succeeded"
                  ? "正在保存学习计划"
                  : "正在把资料整理成学习计划"}
              </h2>
              <p>完成后会保存每天的学习目标、资料和任务。</p>
              {build && ["queued", "running"].includes(build.job.status) ? (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void action("cancel")}
                >
                  停止生成
                </button>
              ) : null}
            </div>
          ) : (
            <div className="cloud-empty">
              <h2>
                {build.job.status === "cancelled"
                  ? "已停止生成"
                  : "这次计划未能完成"}
              </h2>
              <p>{jobError(build.job.errorCode)}</p>
              {build.job.attemptCount < 3 ? (
                <button
                  className="btn btn-black"
                  disabled={busy}
                  onClick={() => void action("retry")}
                >
                  按原设置重试
                </button>
              ) : null}
              <button
                className="btn"
                disabled={busy}
                onClick={() => setGenerate(true)}
              >
                重新选择资料
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {selectedBuild?.personalization ? (
            <details className="cloud-archive-note">
              <summary>生成依据</summary>
              <p>
                {selectedBuild.personalization.enabled &&
                selectedBuild.personalization.profileVersion
                  ? `使用已确认学习档案 v${selectedBuild.personalization.profileVersion}`
                  : "未使用学习档案"}{" "}
                · 每天 {selectedBuild.dailyMinutes} 分钟（
                {
                  {
                    request: "本次设置",
                    profile: "学习档案",
                    product: "默认设置",
                  }[selectedBuild.personalization.origins.dailyMinutes]
                }
                ） · {selectedBuild.days} 天
              </p>
              <p>
                生成时的档案与资料版本已固定，后续修改不会改写这份计划或完成记录。
              </p>
            </details>
          ) : null}
          <PlansPanel
            studySetId={studySetId}
            onNavigate={onNavigate}
            slim
            taskOrder={
              savedBuilds.find(
                (b) =>
                  b.planId ===
                  new URLSearchParams(path.split("?")[1]).get("planId"),
              )?.taskIds
            }
            onGenerate={() => setGenerate(true)}
          />
        </>
      )}
      {generate ? (
        <GenerateDialog
          key={root}
          materials={materials}
          root={root}
          onClose={() => setGenerate(false)}
          onCreated={(b) => {
            setGenerate(false);
            onNavigate(base + "?slimJob=" + b.id);
          }}
        />
      ) : null}
    </>
  );
}
