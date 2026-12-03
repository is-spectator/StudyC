import { useState } from "react";
import InteractiveSegmentDiagram from "./InteractiveSegmentDiagram";
import SegmentDiagram from "./SegmentDiagram";
import { addLessonPair, removeLessonPair, wholeAnswer } from "./lesson-draft";
import type { AdultHelp, CurrentLessonStep, LessonDraft } from "./lesson-api";
import { hasGroupingRecord, pairEditorIsPrimary } from "./lesson-presentation";

export const adultHelpLabels: Record<AdultHelp, string> = {
  unknown: "还不清楚有没有额外帮助", none: "没有数学帮助",
  access_only: "只读题、放大或忠实代笔", math_hint: "提醒了解题方法", answer: "给出了部分或全部答案",
};

export default function LessonAnswerEditor({ step, draft, onChange, selectedEndpoint, onSelectedEndpoint, disabled, graphAlreadyShown = false }: {
  step: CurrentLessonStep; draft: LessonDraft; onChange: (draft: LessonDraft, selectedEndpoint?: string | null) => void;
  selectedEndpoint: string | null; onSelectedEndpoint: (id: string | null) => void; disabled: boolean;
  graphAlreadyShown?: boolean;
}) {
  const [pointMode, setPointMode] = useState<"endpoint" | "between">("endpoint");
  const [expression, setExpression] = useState<"point" | "written">(step.presentation?.expressionPreference ?? "point");
  const graph = step.graph ?? step.context?.step.graph ?? null;
  const labels = new Map(graph?.positions.map((position) => [position.id, position.label]));
  const names = (ids: string[]) => ids.map((id) => labels.get(id) ?? id).join("、") || "尚未选择";
  const canListPairs = ["enumeration", "grouping", "explanation"].includes(step.responseKind);
  const primaryPairs = pairEditorIsPrimary(step) && expression === "point";
  function choose(id: string) {
    if (disabled) return;
    if (step.responseKind === "endpoints") {
      const key = pointMode === "endpoint" ? "endpointIds" : "betweenIds";
      const values = draft[key];
      const next = values.includes(id) ? values.filter((value) => value !== id) : key === "endpointIds" && values.length >= 2 ? [values[1], id] : [...values, id];
      onChange({ ...draft, [key]: next });
    } else if (canListPairs) {
      if (!selectedEndpoint) onSelectedEndpoint(id);
      else if (selectedEndpoint === id) onSelectedEndpoint(null);
      else if (draft.pairs.length < 300 && draft.pairEvents.length < 1000) onChange(addLessonPair(draft, selectedEndpoint, id), null);
    }
  }
  const selected = step.responseKind === "endpoints" ? pointMode === "endpoint" ? draft.endpointIds : draft.betweenIds : selectedEndpoint ? [selectedEndpoint] : [];
  const pairRecords = <>
    {!primaryPairs && graph ? <InteractiveSegmentDiagram graph={graph} selectedIds={selected} onSelect={choose} disabled={disabled} /> : null}
    <p className="cloud-field-hint">可以依次选两个不同位置，把你要记录的线段留下；也可以用文字或口述代记。</p>
    {selectedEndpoint ? <p role="status">已选 {labels.get(selectedEndpoint) ?? selectedEndpoint}，再选另一端；再次选它可取消。</p> : null}
    <ul className="lesson-pair-list" aria-label="你记录的线段">{draft.pairs.map((pair, index) => <li key={`${index}:${pair.from}:${pair.to}`}><span>{labels.get(pair.from) ?? pair.from}{labels.get(pair.to) ?? pair.to}</span><button type="button" className="btn" disabled={draft.pairEvents.length >= 1000} aria-label={`移除记录 ${index + 1} ${labels.get(pair.from) ?? pair.from}${labels.get(pair.to) ?? pair.to}`} onClick={() => onChange(removeLessonPair(draft, index))}>移除</button></li>)}</ul>
    {draft.pairEvents.length >= 1000 || draft.pairs.length >= 300 ? <p role="alert">本步留下的操作记录已经很多，请先提交记录或暂停保存。</p> : null}
  </>;
  const totalInput = <label>{step.responseKind === "sum_check" ? "这次核对的结果（题干中的 54 待检查）" : "你填写的总数（可以暂不填）"}<input type="number" name="lessonTotal" aria-label={step.responseKind === "sum_check" ? "这次核对的结果" : "你填写的总数"} min={0} max={10000} step={1} value={draft.total ?? ""} onChange={(event) => onChange({ ...draft, total: wholeAnswer(event.target.value) })} /></label>;
  const groupInputs = <>
    {step.scaffold ? <div className="lesson-group-table"><table><thead><tr><th scope="col">从这里出发</th><th scope="col">你记录的本组条数</th></tr></thead><tbody>{step.scaffold.startLabels.map((label) => {
      const startId = graph?.positions.find((position) => position.label === label)?.id ?? label;
      const group = draft.groupCounts.find((current) => current.startId === startId);
      return <tr key={startId}><th scope="row">{label}</th><td><input type="number" min={0} max={10000} step={1} aria-label={`${label} 组条数`} value={group?.count ?? ""} onChange={(event) => {
        const count = wholeAnswer(event.target.value);
        onChange({ ...draft, groupCounts: group ? draft.groupCounts.map((current) => current.startId === startId ? { ...current, count } : current) : [...draft.groupCounts, { startId, count }] });
      }} /></td></tr>;
    })}</tbody></table></div> : null}
    {totalInput}
  </>;
  const textInput = <label>{step.responseKind === "explanation" ? "用自己的话、指图记录来说明" : "自己的记录（也可以口述，由大人忠实代记）"}<textarea name="lessonText" aria-label="自己的记录" rows={3} maxLength={4000} value={draft.text} onChange={(event) => onChange({ ...draft, text: event.target.value })} placeholder="留下实际想法；不方便写时，可以请大人按原话记录。" /></label>;
  return <fieldset className="lesson-answer" disabled={disabled}>
    <legend className="lesson-visually-hidden">本步作答</legend>
    {step.presentation && step.responseKind !== "sum_check" ? <div className="lesson-action-row" role="group" aria-label="本步记录方式"><button type="button" className="btn" aria-pressed={expression === "point"} onClick={() => setExpression("point")}>用指图记录</button><button type="button" className="btn" aria-pressed={expression === "written"} onClick={() => setExpression("written")}>用文字记录</button><p className="cloud-field-hint">换入口不会删掉已经留下的记录。</p></div> : step.responseKind === "sum_check" ? <p className="cloud-field-hint">这一步用数字、文字或口述核对题干给出的算式，不需要画图。54 来自题干，不是你的计算记录。</p> : null}
    {step.context ? <section className="lesson-own-answer"><h3>继续用刚才的 {step.context.questionId} 图</h3>{step.context.answer ? <><p>你前面留下的记录：</p><p>{step.context.answer.pairs.map((pair) => `${labels.get(pair.from) ?? pair.from}${labels.get(pair.to) ?? pair.to}`).join("、") || "还没有端点对记录"}</p>{step.context.answer.total !== null ? <p>你填写的总数：{step.context.answer.total}</p> : null}{step.context.answer.text ? <p className="lesson-prewrap">{step.context.answer.text}</p> : null}</> : <p>之前没有留下作答过程，可以继续指图或说明。</p>}</section> : null}
    {step.responseKind === "endpoints" ? <div className="lesson-action-row" role="group" aria-label="选择要标的位置"><button type="button" className="btn" aria-pressed={pointMode === "endpoint"} onClick={() => setPointMode("endpoint")}>标出两端</button><button type="button" className="btn" aria-pressed={pointMode === "between"} onClick={() => setPointMode("between")}>标出中间经过的位置</button></div> : null}
    {graph && (primaryPairs || step.responseKind === "endpoints") ? <InteractiveSegmentDiagram graph={graph} selectedIds={selected} onSelect={choose} disabled={disabled} /> : graph && !graphAlreadyShown ? <SegmentDiagram graph={graph} caption="当前题图" /> : null}
    {primaryPairs ? pairRecords : null}
    {step.responseKind === "endpoints" ? <div className="lesson-own-answer"><p>你标出的两端：{names(draft.endpointIds)}</p><p>你标出的中间位置：{names(draft.betweenIds)}</p></div> : null}
    {step.responseKind === "same_segment" ? <div className="lesson-action-row" role="group" aria-label="判断线段是否相同"><button type="button" className="btn" aria-pressed={draft.choice === "same"} onClick={() => onChange({ ...draft, choice: "same" })}>同一条线段</button><button type="button" className="btn" aria-pressed={draft.choice === "different"} onClick={() => onChange({ ...draft, choice: "different" })}>两条不同的线段</button></div> : null}
    {step.responseKind === "grouping" ? step.id === "G04" ? <>
      <p className="cloud-field-hint">这一步先看分组讲解，看完可以继续；想试着记录时再展开。不需要逐条点选线段。</p>
      <details className="lesson-optional-record" open={hasGroupingRecord(draft) || undefined}><summary>试着记录分组与合计（选做）{hasGroupingRecord(draft) ? " · 已有记录" : ""}</summary>{groupInputs}</details>
    </> : groupInputs : null}
    {["enumeration", "sum_check"].includes(step.responseKind) ? totalInput : null}
    {["explanation", "sum_check"].includes(step.responseKind) || expression === "written" ? textInput : <details className="lesson-optional-record" open={!!draft.text || undefined}><summary>用文字或口述补充记录（选填）{draft.text ? " · 已有记录" : ""}</summary>{textInput}</details>}
    {canListPairs && !primaryPairs ? <details className="lesson-optional-record" open={!!(draft.pairs.length || draft.pairEvents.length || selectedEndpoint) || undefined}><summary>用图补充端点记录（选填）{draft.pairs.length || draft.pairEvents.length ? " · 已有记录" : ""}</summary><p className="cloud-field-hint">这是另一种留下过程的方式，不要求和分组、口述全部做完。</p>{pairRecords}</details> : null}
    <details className="lesson-adult-help"><summary>请陪学的大人如实记录额外帮助</summary><label>这一次大人提供了什么帮助？<select aria-label="成人提供的帮助" value={draft.adultHelp} onChange={(event) => onChange({ ...draft, adultHelp: event.target.value as AdultHelp })}>{(Object.keys(adultHelpLabels) as AdultHelp[]).map((value) => <option key={value} value={value}>{adultHelpLabels[value]}</option>)}</select></label><p className="cloud-field-hint">这里只记录实际发生的帮助，不影响继续学习。不清楚时保留“不清楚”。</p></details>
  </fieldset>;
}
