import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { isDefiniteStudyMutationRejection } from "./pending-operation-errors";
import { captureStorageSession } from "../lib/account-storage";
import type { LessonSession } from "./lesson-api";
import { createLessonTeachingApi, teachingTurnIsCurrent, type LessonTeachingTurn, type TeachingApplyResult } from "./lesson-teaching-api";
import { clearTeachingOperation, readTeachingOperation, saveTeachingOperation, type PendingTeachingOperation } from "./lesson-teaching-local";

type Props = {
  studySetId: string; session: LessonSession; disabled: boolean;
  onEnabled: (enabled: boolean) => void;
  onPending: (kind: PendingTeachingOperation["kind"] | null) => void;
  acquire: () => boolean; release: () => void;
  onAccepted: (result: TeachingApplyResult, operation: PendingTeachingOperation) => void;
  onConflict: () => void;
  onViewPractice: () => void;
};
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "小C暂时没有完成请求，可以使用标准提示。";

export default function LessonTeachingPanel(props: Props) {
  const { request } = useAuth(), { studySetId, session } = props;
  const api = useMemo(() => createLessonTeachingApi(request, studySetId, session.id), [request, studySetId, session.id]);
  const [enabled, setEnabled] = useState(false), [loaded, setLoaded] = useState(false);
  const [turn, setTurn] = useState<LessonTeachingTurn | null>(null), [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(() => readTeachingOperation(session.id));
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0), [storageWarning, setStorageWarning] = useState(false);
  const [pollTick, setPollTick] = useState(0);
  const [practiceScheduled, setPracticeScheduled] = useState(false);
  const live = useRef(props); live.current = props;
  const scope = useRef<AbortController | null>(null), working = useRef(false);
  const current = turn && teachingTurnIsCurrent(turn, session) ? turn : null;
  const waiting = current?.status === "queued" || current?.status === "running";
  const available = !props.disabled && session.status === "active" && session.delivery?.status !== "issued";

  useEffect(() => {
    const controller = new AbortController(); scope.current = controller;
    return () => controller.abort();
  }, [api]);
  useEffect(() => { live.current.onPending(pending?.kind ?? null); }, [pending]);
  useEffect(() => {
    const controller = new AbortController();
    void api.list(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setEnabled(result.enabled); setLoaded(true); live.current.onEnabled(result.enabled);
      setTurn(result.items.find((item) => teachingTurnIsCurrent(item, live.current.session)) ?? null);
      setError("");
    }).catch((cause) => { if (!controller.signal.aborted) { setLoaded(true); setError(errorText(cause)); } });
    return () => controller.abort();
  }, [api, session.version, refresh]);
  useEffect(() => {
    if (!waiting || !current || pending || busy) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.load(current.id, controller.signal).then((result) => {
        if (!controller.signal.aborted) { setTurn(result.turn); setError(""); setPollTick((v) => v + 1); }
      }).catch((cause) => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, 1500);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [api, current?.id, current?.status, current?.updatedAt, pending, busy, waiting, refresh, pollTick]);

  async function execute(operation: PendingTeachingOperation) {
    if (working.current || !live.current.acquire()) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    const stillAccount = captureStorageSession(), signal = scope.current?.signal;
    const other = readTeachingOperation(operation.sessionId);
    if (other && (other.clientRequestId !== operation.clientRequestId || other.kind !== operation.kind)) {
      setPending(other); live.current.onPending(other.kind);
      setError("另一个窗口留有尚未核对的小C请求。先核对原请求，当前作答草稿仍保留。");
      working.current = false; setBusy(false); live.current.release(); return;
    }
    // Persist before transmission. A quota failure must not create an untrackable mutation.
    if (!saveTeachingOperation(operation)) {
      setStorageWarning(true); setError("本机未能保存原请求，暂未发送。可先使用标准提示，释放浏览器存储后再试。");
      working.current = false; setBusy(false); live.current.release(); return;
    }
    setPending(operation); live.current.onPending(operation.kind);
    try {
      const input = { clientRequestId: operation.clientRequestId, expectedSessionVersion: operation.expectedSessionVersion };
      if (operation.kind === "apply") {
        const result = await api.apply(operation.turnId!, input, signal);
        if (signal?.aborted || !stillAccount()) return;
        setTurn(result.turn); live.current.onAccepted(result, operation);
        const advice = result.turn.knowledgeAdvice?.action;
        setPracticeScheduled(result.status === "applied" && advice === "practice");
        setNotice(result.status === "stale" ? "课堂或学习记录已变化，这次没有再次应用旧建议；原有帮助记录和作答草稿仍保留。"
          : advice === "practice" ? "后续练习已安排在学习卡里。可以完成当前题目，也可以保存后去看看。"
          : advice === "try" ? "先按自己的想法继续试一试。这次没有显示数学提示，需要时仍可以请求帮助。"
          : result.turn.deliveryId === null ? "小C建议先休息。你可以使用“暂停并保存”，也可以继续当前任务。"
          : "这一步的审核帮助已经取回。查看正文，实际显示后才会记录帮助。");
      } else {
        const result = operation.kind === "create" ? await api.create(input, signal)
          : operation.kind === "retry" ? await api.retry(operation.turnId!, operation.clientRequestId, signal)
          : await api.cancel(operation.turnId!, signal);
        if (signal?.aborted || !stillAccount()) return;
        setTurn(result.turn);
        setNotice(operation.kind === "cancel" ? "这次小C请求已取消。你可以继续作答或使用标准提示。" : !teachingTurnIsCurrent(result.turn, live.current.session) ? "原请求已核对，课堂已经变化，旧建议不会在当前任务显示。" : "");
      }
      clearTeachingOperation(operation); setPending(null); live.current.onPending(null); setStorageWarning(false);
    } catch (cause) {
      if (signal?.aborted || !stillAccount()) return;
      setError(errorText(cause));
      if (isDefiniteStudyMutationRejection(cause)) {
        clearTeachingOperation(operation); setPending(null); live.current.onPending(null);
        if (cause.status === 409 && operation.kind === "apply") live.current.onConflict();
        setRefresh((v) => v + 1);
      } else setNotice("结果尚未确认，原请求已保留。请按原请求核对或重试，不会自动重复发送。");
    } finally {
      working.current = false;
      if (!signal?.aborted && stillAccount()) { setBusy(false); live.current.release(); }
    }
  }
  function start(kind: PendingTeachingOperation["kind"]) {
    const value = live.current.session;
    if (pending || props.disabled || !value.currentStep || (kind !== "cancel" && !available)) return;
    void execute({ schema: 1, sessionId: value.id, stepId: value.currentStep.id, kind, clientRequestId: crypto.randomUUID(), expectedSessionVersion: value.version, turnId: kind === "create" ? null : current!.id });
  }

  // Disabled installations preserve the original standard-help flow without a dead Agent button.
  if (!enabled && !pending) return error ? <div className="lesson-teaching-status"><p className="cloud-field-hint">小C状态暂时无法读取；标准提示仍可使用。</p><button className="btn" disabled={busy} onClick={() => setRefresh((v) => v + 1)}>重新读取小C状态</button></div> : null;
  return <section className="lesson-teaching-panel" aria-label="小C课堂帮助">
    <div><h3>让小C帮你选下一步</h3><p className="cloud-field-hint">小C结合已有的答题记录，选择继续尝试、合适的提示或后续练习。标准提示仍可直接使用。</p></div>
    {error ? <p role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {practiceScheduled ? <button className="btn" disabled={busy || props.disabled} onClick={props.onViewPractice}>保存并查看后续练习</button> : null}
    {storageWarning ? <p role="alert">请求尚未发送，请勿以为已收到帮助。</p> : null}
    {pending ? <div className="lesson-teaching-recovery"><p>有一次小C{pending.kind === "apply" ? "建议应用" : "请求"}需要核对。原请求和作答草稿仍保留。</p><button className="btn" disabled={busy} onClick={() => void execute(pending)}>{pending.kind === "apply" ? "核对并恢复原应用结果" : "按原小C请求重试"}</button><button className="btn" disabled={busy} onClick={() => setRefresh((v) => v + 1)}>读取小C最新状态</button></div> : null}
    {!pending && waiting ? <><p role="status">{current.status === "queued" ? "小C请求已排队，尚未收到帮助。" : "小C正在选择本步帮助，尚未收到提示正文。"}</p><button className="btn" disabled={busy || props.disabled} onClick={() => start("cancel")}>取消这次小C请求</button></> : null}
    {!pending && current?.status === "succeeded" ? <>
      <p>{current.knowledgeAdvice?.action === "practice" ? `小C建议接下来练习：${current.knowledgeAdvice.practiceTitle}`
        : current.knowledgeAdvice?.action === "try" ? "小C建议先保留自己的想法，继续独立试一试。"
        : current.suggestsPause ? "小C建议先休息一下。是否暂停由你决定。" : "小C选好了这一步的审核帮助。确认后才会显示正文。"}</p>
      {current.knowledgeAdvice ? <p className="cloud-field-hint">{current.knowledgeAdvice.reason}</p> : null}
      <button className="btn btn-black" disabled={!available || busy} onClick={() => start("apply")}>{current.knowledgeAdvice?.action === "practice" ? "安排这次练习"
        : current.knowledgeAdvice?.action === "try" ? "继续自己试一试" : current.suggestsPause ? "记录这条休息建议" : "使用这一步的帮助"}</button>
    </> : null}
    {!pending && current && ["failed", "interrupted"].includes(current.status) ? <><p>小C这次没有完成请求。作答记录没有改变，可以使用标准提示。</p><button className="btn" disabled={!available || busy} onClick={() => start("retry")}>重试这次小C请求</button></> : null}
    {!pending && (!current || current.status === "cancelled") ? <button className="btn" disabled={!loaded || !enabled || !available || busy} onClick={() => start("create")}>请小C帮我看看</button> : null}
    {error && !pending ? <button className="btn" disabled={busy} onClick={() => setRefresh((v) => v + 1)}>读取小C最新状态</button> : null}
  </section>;
}
