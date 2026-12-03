import { adultAvailabilityLabels, type PreparationSettingsDraft } from "./preparation-settings";

export default function PreparationSettingsEditor({ value, onChange, disabled, needsAdultReading }: {
  value: PreparationSettingsDraft; onChange: (value: PreparationSettingsDraft) => void; disabled: boolean; needsAdultReading: boolean;
}) {
  const change = <K extends keyof PreparationSettingsDraft>(key: K, next: PreparationSettingsDraft[K]) => onChange({ ...value, [key]: next });
  return <fieldset disabled={disabled} className="preparation-settings">
    <legend>今天怎样安排</legend>
    <label>今天能陪孩子到哪里？<select name="adultAvailability" value={value.adultAvailability} onChange={(event) => change("adultAvailability", event.target.value as PreparationSettingsDraft["adultAvailability"])}><option value="">请选择今天的实际情况</option>{Object.entries(adultAvailabilityLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
    {needsAdultReading && value.adultAvailability !== "present" ? <p className="reviewed-course-note">孩子需要大人读题。今天可以先把课备好；有人能陪完时再开课，当前版本不会自动朗读。</p> : null}
    <label>今天可用时间（分钟）<input name="preparationMinutes" type="number" inputMode="numeric" min={5} max={60} step={1} value={value.sessionMinutes} onChange={(event) => change("sessionMinutes", event.target.value)} /></label>
    <div className="learner-time-options" role="group" aria-label="今天可用时间快捷选择">{[5, 10, 15].map((minutes) => <button key={minutes} type="button" className="btn" aria-pressed={value.sessionMinutes === String(minutes)} onClick={() => change("sessionMinutes", String(minutes))}>{minutes} 分钟</button>)}</div>
    <label>先了解一下起点吗？<select name="diagnosticMode" value={value.diagnosticMode} onChange={(event) => change("diagnosticMode", event.target.value as PreparationSettingsDraft["diagnosticMode"])}><option value="take">先试两道小图题，再安排课程</option><option value="skip">这次跳过诊断，先按已知信息备课</option></select></label>
    <p className="cloud-field-hint">诊断可暂停，不会因为没做完就记错。跳过时会保留“起点待观察”，不会补造学情。</p>
    <details className="learner-more"><summary>这节课的讲法和作答方式（可选）</summary>
      <label>课程怎样开始？<select name="lessonPresentation" value={value.presentationPreference} onChange={(event) => change("presentationPreference", event.target.value as PreparationSettingsDraft["presentationPreference"])}><option value="unspecified">沿用孩子学习卡中的偏好</option><option value="try_first">先自己试，再看需要的讲解</option><option value="show_first">先看一个示范，再试一题</option></select></label>
      <label>先用哪种方式记录？<select name="lessonExpression" value={value.expressionPreference} onChange={(event) => change("expressionPreference", event.target.value as PreparationSettingsDraft["expressionPreference"])}><option value="unspecified">沿用已有设置，未知时用指图</option><option value="point">指图、选两端来记录</option><option value="written">先用文字记录自己的想法</option></select></label>
      <p className="cloud-field-hint">这只安排本次课程；交给孩子后，开始前还可以改。不改变孩子的数学能力记录。</p>
    </details>
  </fieldset>;
}
