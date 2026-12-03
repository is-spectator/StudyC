import type { CourseVisual, VisualObject } from "./course-market-api.ts";
import type { CSSProperties } from "react";
import { objectAccessibleName, pairedVisualRows } from "./course-market-interaction.ts";

const colors = { blue: "#8daac4", orange: "#dca478", green: "#9dae83", purple: "#b4a0c0", red: "#d58c7c" };
export function CourseObject({ object }: { object: VisualObject }) {
  const color = colors[object.color];
  const common = { fill: color, stroke: "#504c43", strokeWidth: 2, strokeLinejoin: "round" as const };
  return <svg viewBox="0 0 80 80" aria-hidden="true" className={`cm-object cm-object-${object.size}`}>
    {object.kind === "cube" ? <><path {...common} d="M13 25 40 10 67 25 67 56 40 72 13 56Z" /><path d="M13 25 40 41 67 25M40 41V72" fill="none" stroke="#504c43" strokeWidth="2" /><path d="M13 25 40 10 67 25 40 41Z" fill="#fff" opacity=".25" /></> : null}
    {object.kind === "cuboid" ? <><path {...common} d="M7 28 55 13 73 27 73 52 25 68 7 54Z" /><path d="M7 28 25 42 73 27M25 42V68" fill="none" stroke="#504c43" strokeWidth="2" /><path d="M7 28 55 13 73 27 25 42Z" fill="#fff" opacity=".25" /></> : null}
    {object.kind === "sphere" ? <><circle {...common} cx="40" cy="41" r="28" /><ellipse cx="32" cy="28" rx="10" ry="7" fill="white" opacity=".4" transform="rotate(-30 32 28)" /><path d="M24 60Q49 76 64 48" fill="none" stroke="#504c43" opacity=".24" strokeWidth="5" /></> : null}
    {object.kind === "cylinder" ? <><path {...common} d="M16 24V58C16 73 64 73 64 58V24Z" /><ellipse {...common} cx="40" cy="24" rx="24" ry="10" /><path d="M16 58C16 72 64 72 64 58" fill="none" stroke="#504c43" strokeWidth="2" /></> : null}
    {object.kind === "counter" ? <><circle {...common} cx="40" cy="40" r="25" /><circle cx="40" cy="40" r="18" fill="none" stroke="white" opacity=".5" strokeWidth="2" /></> : null}
    {object.kind === "apple" || object.kind === "pear" ? <><path {...common} d={object.kind === "apple" ? "M40 25C14 10 7 40 20 60C28 73 34 66 40 67C46 66 52 73 60 60C73 40 66 10 40 25Z" : "M33 22C32 36 16 39 16 55C16 75 64 75 64 55C64 39 48 36 47 22Z"} /><path d="M40 25Q38 14 46 9" fill="none" stroke="#504c43" strokeWidth="3" /><path d="M43 17Q56 8 61 20Q50 26 43 17" fill="#8f9f71" stroke="#504c43" strokeWidth="1.5" /></> : null}
    {object.kind === "rabbit" || object.kind === "bear" ? <><ellipse {...common} cx="27" cy={object.kind === "rabbit" ? 19 : 25} rx={object.kind === "rabbit" ? 9 : 12} ry={object.kind === "rabbit" ? 18 : 12} /><ellipse {...common} cx="53" cy={object.kind === "rabbit" ? 19 : 25} rx={object.kind === "rabbit" ? 9 : 12} ry={object.kind === "rabbit" ? 18 : 12} /><ellipse {...common} cx="40" cy="46" rx="27" ry="25" /><circle cx="30" cy="43" r="2.4" fill="#3e3932" /><circle cx="50" cy="43" r="2.4" fill="#3e3932" /><path d="M36 52Q40 58 44 52M40 50V55" fill="none" stroke="#3e3932" strokeWidth="2" strokeLinecap="round" /></> : null}
  </svg>;
}
export default function CourseVisualPanel({ visual, selectableIds = [], selectedIds = [], onSelect, disabled = false }: { visual: CourseVisual; selectableIds?: string[]; selectedIds?: string[]; onSelect?: (id: string) => void; disabled?: boolean }) {
  const paired = pairedVisualRows(visual);
  const renderObject = (object: VisualObject) => {
    const label = objectAccessibleName(object, visual.kind), showLabel = visual.kind === "shapes";
    return selectableIds.includes(object.id) && onSelect ? <button key={object.id} type="button" className={`cm-object-button ${selectedIds.includes(object.id) ? "is-selected" : ""}`} aria-label={label} aria-pressed={selectedIds.includes(object.id)} disabled={disabled} onClick={() => onSelect(object.id)}><CourseObject object={object} />{showLabel ? <span>{object.label}</span> : null}</button> : <div key={object.id} className="cm-object-static" role="img" aria-label={label}><CourseObject object={object} />{showLabel ? <span>{object.label}</span> : null}</div>;
  };
  return <figure className={`cm-visual cm-visual-${visual.layout}`} aria-label={visual.caption}>
    <div className="cm-visual-groups" style={paired ? { "--cm-pair-columns": paired.columns } as CSSProperties : undefined}>{paired ? paired.rows.map(group => <div className="cm-visual-group" key={group.id}><strong>{group.label}</strong><div className="cm-objects">{group.slots.map((object, index) => object ? renderObject(object) : <div key={`empty-${index}`} className="cm-object-empty" aria-hidden="true" />)}</div></div>) : visual.groups.map(group => <div className="cm-visual-group" key={group.id}>
      <strong>{group.label}</strong><div className="cm-objects">{group.objects.map(renderObject)}</div>
    </div>)}</div><figcaption>{visual.caption}</figcaption>
  </figure>;
}
