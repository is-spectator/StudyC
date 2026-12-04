import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthProvider";
import { AuthApiError } from "../auth/api";
import Modal from "./Modal";
import { createLearnerApi, type Learner, type LearnerFields } from "./learner-api";
import { learnerDraft, parseLearnerDraft, sameLearnerDraft, type DraftErrors, type LearnerDraft } from "./learner-form";

const fieldLabels: Record<keyof LearnerFields, string> = {
  nickname: "孩子的称呼", ageMonths: "年龄", language: "讲解语言",
  readingSupport: "读题方式", responseMode: "作答方式", sessionMinutes: "一次可用时间",
  learningGoal: "学习目标", parentDescription: "家长原话", presentationPreference: "今天怎样开始",
};
const choices: Record<string, string> = {
  "zh-CN": "中文", en: "English", self_read: "孩子自己读题", adult_read: "需要大人读题",
  point: "指图或选择端点", speak: "口头回答", write: "书写回答",
  try_first: "先自己试试", example_first: "先看一个示范", concise: "简洁说明重点",
};
function fieldValue(key: keyof LearnerFields, fields: LearnerFields): string {
  const value = fields[key];
  if (value === null || value === "") return "未填写";
  if (key === "ageMonths" && typeof value === "number") return `${Math.floor(value / 12)} 岁 ${value % 12} 个月`;
  if (key === "sessionMinutes") return `${value} 分钟`;
  return choices[String(value)] ?? String(value);
}
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "暂时没有完成，请重试。";

export default function LearnerCardDialog({ onClose }: { onClose: () => void }) {
  const { request } = useAuth();
  const api = useMemo(() => createLearnerApi(request), [request]);
  const [learner, setLearner] = useState<Learner | null>(null);
  const [draft, setDraft] = useState<LearnerDraft | null>(null);
  const [latest, setLatest] = useState<Learner | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState<DraftErrors>({});
  const [needsReview, setNeedsReview] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const scope = useRef<AbortController | null>(null);
  const discardPrompt = useRef<HTMLButtonElement>(null);
  const initialDraft = learner ? learnerDraft(learner.fields) : null;
  const dirty = !!draft && !!initialDraft && !sameLearnerDraft(draft, initialDraft);

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    setBusy(true);
    void api.load(controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      setLearner(value);
      setDraft(learnerDraft(value.fields));
      setError("");
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [api]);

  useEffect(() => {
    if (!dirty && !(busy && learner)) return;
    const preventLoss = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty, busy, learner]);

  useEffect(() => {
    if (confirmClose) discardPrompt.current?.focus();
  }, [confirmClose]);

  function close() {
    if (busy && learner) {
      setNotice("正在核对保存状态，请稍候再关闭。");
      return;
    }
    if (confirmClose) {
      setConfirmClose(false);
      return;
    }
    if (dirty) setConfirmClose(true);
    else onClose();
  }

  function change<K extends keyof LearnerDraft>(key: K, value: LearnerDraft[K]) {
    setDraft((previous) => previous ? { ...previous, [key]: value } : previous);
    setErrors((previous) => ({ ...previous, [key]: undefined }));
    setNotice("");
  }

  async function reload() {
    if (busy) return;
    const signal = scope.current?.signal;
    setBusy(true);
    setError("");
    try {
      const value = await api.load(signal);
      if (signal?.aborted) return;
      if (learner) {
        // Reading a newer version must never replace the parent's draft.
        setLatest(value);
        setNeedsReview(true);
        setNotice("已读取服务端的最新学习卡。你的草稿仍保留，请选择怎样继续。");
      } else {
        setLearner(value);
        setDraft(learnerDraft(value.fields));
      }
    } catch (cause) {
      if (!signal?.aborted) setError(errorMessage(cause));
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || needsReview || !learner || !draft) return;
    const parsed = parseLearnerDraft(draft);
    setErrors(parsed.errors);
    if (!parsed.fields) {
      setError("请检查标出的填写内容，草稿已保留。");
      return;
    }
    const signal = scope.current?.signal;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await api.save(learner.version, parsed.fields, signal);
      if (signal?.aborted) return;
      setLearner(saved);
      setDraft(learnerDraft(saved.fields));
      setLatest(null);
      setNeedsReview(false);
      setNotice("孩子学习卡已保存。背景与偏好已记录，数学能力仍需实际课堂证据。");
    } catch (cause) {
      if (signal?.aborted) return;
      if (cause instanceof AuthApiError && cause.status === 409 && cause.code !== "account_mismatch") {
        setNeedsReview(true);
        setLatest(null);
        setError("学习卡已在其他窗口更新。你的草稿仍保留，请先读取最新版本，比较后再决定。");
      } else {
        setError(errorMessage(cause));
        if (!(cause instanceof AuthApiError) || cause.status === 0 || cause.status >= 500) {
          setNeedsReview(true);
          setLatest(null);
          setNotice("这次保存的结果尚未确认。请先读取服务端版本，避免重复或覆盖修改。");
        }
      }
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  function acceptLatest(keepDraft: boolean) {
    if (!latest || busy) return;
    const alreadyMatches = !!draft && sameLearnerDraft(draft, learnerDraft(latest.fields));
    setLearner(latest);
    if (!keepDraft) {
      setDraft(learnerDraft(latest.fields));
      setErrors({});
    }
    setLatest(null);
    setNeedsReview(false);
    setError("");
    setNotice(keepDraft
      ? alreadyMatches
        ? "服务端已保存与你的草稿相同的内容，无需再次提交。"
        : "已保留你的草稿，并采用最新版本作为比较依据。请检查后再点保存。"
      : "已采用服务端最新学习卡，原草稿已放弃。");
  }

  return (
    <Modal title="孩子学习卡" onClose={close} trapFocus>
      <p className="cloud-field-hint">先记下足够开始的信息。都可以暂不填写，之后再补充；首版只记录一个孩子。</p>
      {busy && !learner ? <p role="status">正在读取孩子学习卡…</p> : null}
      {confirmClose ? (
        <section className="learner-review" aria-label="确认放弃未保存修改">
          <p>有尚未保存的修改。要放弃这份草稿吗？</p>
          <div className="learner-actions">
            <button ref={discardPrompt} className="btn btn-black" onClick={() => setConfirmClose(false)}>继续编辑</button>
            <button className="btn" onClick={onClose}>放弃修改并关闭</button>
          </div>
        </section>
      ) : null}
      {draft && learner ? (
        <form onSubmit={(event) => void save(event)} noValidate>
          <fieldset disabled={busy || confirmClose}>
            <h3 className="learner-section-title">家长填写的基本信息</h3>
            <p className="cloud-field-hint">{learner.id ? `已保存 v${learner.version} · 来源：家长确认` : "尚未创建学习卡"}{dirty ? " · 有未保存修改" : ""}</p>
            <label>
              孩子的称呼（选填）
              <input name="nickname" value={draft.nickname} maxLength={40} autoComplete="off" onChange={(event) => change("nickname", event.target.value)} aria-invalid={!!errors.nickname} aria-describedby={errors.nickname ? "learner-nickname-error" : undefined} />
              {errors.nickname ? <span id="learner-nickname-error" className="learner-field-error">{errors.nickname}</span> : null}
            </label>
            <fieldset className="learner-age">
              <legend>年龄（选填）</legend>
              <div className="learner-age-grid">
                <label>岁<input type="number" name="ageYears" min={0} max={100} step={1} inputMode="numeric" value={draft.ageYears} placeholder="未知可不填" onChange={(event) => change("ageYears", event.target.value)} aria-invalid={!!errors.ageYears} aria-describedby={errors.ageYears ? "learner-age-error" : "learner-age-hint"} /></label>
                <label>个月<input type="number" name="ageRemainderMonths" min={0} max={11} step={1} inputMode="numeric" value={draft.ageRemainderMonths} placeholder="0～11" onChange={(event) => change("ageRemainderMonths", event.target.value)} aria-invalid={!!errors.ageRemainderMonths} aria-describedby={errors.ageRemainderMonths ? "learner-month-error" : "learner-age-hint"} /></label>
              </div>
              <p id="learner-age-hint" className="cloud-field-hint">两项都空着表示未知；年龄用来调整呈现，不代表数学水平。</p>
              {errors.ageYears ? <p id="learner-age-error" className="learner-field-error">{errors.ageYears}</p> : null}
              {errors.ageRemainderMonths ? <p id="learner-month-error" className="learner-field-error">{errors.ageRemainderMonths}</p> : null}
            </fieldset>
            <label>一次可用时间（分钟，选填）
              <input type="number" name="sessionMinutes" min={5} max={60} step={1} inputMode="numeric" value={draft.sessionMinutes} placeholder="5～60，也可以不填" onChange={(event) => change("sessionMinutes", event.target.value)} aria-invalid={!!errors.sessionMinutes} aria-describedby={errors.sessionMinutes ? "learner-time-error" : undefined} />
              {errors.sessionMinutes ? <span id="learner-time-error" className="learner-field-error">{errors.sessionMinutes}</span> : null}
            </label>
            <div className="learner-time-options" role="group" aria-label="快捷选择一次可用时间">
              {[5, 10, 15].map((minutes) => <button key={minutes} type="button" className="btn" aria-pressed={draft.sessionMinutes === String(minutes)} onClick={() => change("sessionMinutes", String(minutes))}>{minutes} 分钟</button>)}
              <button type="button" className="btn" aria-pressed={draft.sessionMinutes === ""} onClick={() => change("sessionMinutes", "")}>暂不确定</button>
            </div>
            <details className="learner-more">
              <summary>补充读题、作答方式与家长观察（选填）</summary>
              <div className="form-grid">
                <label>读题方式<select name="readingSupport" value={draft.readingSupport} onChange={(event) => change("readingSupport", event.target.value as LearnerDraft["readingSupport"])}><option value="">暂不确定</option><option value="self_read">孩子自己读题</option><option value="adult_read">需要大人读题</option></select></label>
                <label>作答方式<select name="responseMode" value={draft.responseMode} onChange={(event) => change("responseMode", event.target.value as LearnerDraft["responseMode"])}><option value="">暂不确定</option><option value="point">指图或选择端点</option><option value="speak">口头回答</option><option value="write">书写回答</option></select></label>
              </div>
              <label>讲解语言<select name="language" value={draft.language} onChange={(event) => change("language", event.target.value as LearnerDraft["language"])}><option value="">暂不确定</option><option value="zh-CN">中文</option><option value="en">English</option></select></label>
              <label>学习目标（选填）<textarea name="learningGoal" value={draft.learningGoal} rows={2} maxLength={1000} placeholder="例如：能自己说明为什么这样数" onChange={(event) => change("learningGoal", event.target.value)} aria-invalid={!!errors.learningGoal} aria-describedby={errors.learningGoal ? "learner-goal-error" : undefined} />{errors.learningGoal ? <span id="learner-goal-error" className="learner-field-error">{errors.learningGoal}</span> : null}</label>
              <h3 className="learner-section-title">家长原话</h3>
              <p className="cloud-field-hint">记录你看到的反应或孩子说的话。它们是可修改的描述，不是性格类型或能力结论。</p>
              <label>想让我们知道的情况（选填）<textarea name="parentDescription" value={draft.parentDescription} rows={3} maxLength={1000} placeholder="例如：他通常想先自己试，今天需要我帮忙读题" onChange={(event) => change("parentDescription", event.target.value)} aria-invalid={!!errors.parentDescription} aria-describedby={errors.parentDescription ? "learner-description-error" : undefined} />{errors.parentDescription ? <span id="learner-description-error" className="learner-field-error">{errors.parentDescription}</span> : null}</label>
              <label>今天怎样开始<select name="presentationPreference" value={draft.presentationPreference} onChange={(event) => change("presentationPreference", event.target.value as LearnerDraft["presentationPreference"])}><option value="">暂不确定</option><option value="try_first">先自己试试</option><option value="example_first">先看一个示范</option><option value="concise">简洁说明重点</option></select></label>
              <p className="cloud-field-hint">下次想换方式可以再改，不会据此给孩子贴固定学习类型标签。</p>
            </details>
            <div className="learner-actions">
              <button type="submit" className="btn btn-black" disabled={needsReview || (!!learner.id && !dirty)}>{busy ? "正在保存…" : learner.id ? "保存孩子学习卡" : "保存并创建学习卡"}</button>
              <button type="button" className="btn" onClick={close}>取消</button>
            </div>
          </fieldset>
        </form>
      ) : null}
      {error ? <div className="cloud-error" role="alert"><p>{error}</p>{!busy && !latest ? <button className="btn" onClick={() => void reload()}>{learner ? "读取最新版本（保留草稿）" : "重新读取学习卡"}</button> : null}</div> : null}
      {needsReview && !error && !latest ? <button className="btn" disabled={busy} onClick={() => void reload()}>读取最新版本（保留草稿）</button> : null}
      {latest ? (
        <section className="learner-review" aria-label="比较最新版本与草稿">
          <h3>服务端最新版本{latest.id ? ` v${latest.version}` : "（尚未创建）"}</h3>
          <p className="cloud-field-hint">上面的表单仍是你的草稿。按草稿保存会覆盖服务端对应字段，请先查看。选择保留草稿后，也需要再次点保存才会提交。</p>
          <details><summary>查看服务端已保存的内容</summary><dl>{(Object.keys(fieldLabels) as (keyof LearnerFields)[]).map((key) => <div key={key}><dt>{fieldLabels[key]}</dt><dd>{fieldValue(key, latest.fields)}</dd></div>)}</dl></details>
          <div className="learner-actions">
            <button className="btn btn-black" onClick={() => acceptLatest(true)}>保留我的草稿，检查后再保存</button>
            <button className="btn" onClick={() => acceptLatest(false)}>放弃草稿，采用最新版本</button>
          </div>
        </section>
      ) : null}
      {notice ? <p className="cloud-field-hint" role="status">{notice}</p> : null}
      {learner ? <section className="learner-evidence" aria-label="实际课堂证据">
        <h3 className="learner-section-title">实际课堂证据</h3>
        <p className="cloud-field-hint">线段计数 · 学习卡暂未归并持续课堂证据。以下能力分别保留为未观察，家长填写的背景与偏好不作为数学证据。</p>
        <ul>{learner.skills.map((skill) => <li key={skill.id}><span>{skill.id} {skill.label}</span><span>未观察</span></li>)}</ul>
        <p className="cloud-field-hint">课程安排中的暂定理由可以结合本次原始记录核对；持续学情结论需要后续真实作答与实际帮助证据。</p>
      </section> : null}
    </Modal>
  );
}
