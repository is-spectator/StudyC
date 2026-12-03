import { useId } from "react";
import { segmentGraphLayout, type SegmentGraph } from "./segment-graph";

export default function InteractiveSegmentDiagram({ graph, selectedIds, onSelect, disabled = false }: {
  graph: SegmentGraph;
  selectedIds: readonly string[];
  onSelect: (id: string) => void;
  disabled?: boolean;
}) {
  const titleId = useId();
  const { width, height, labelFontSize, positions } = segmentGraphLayout(graph);
  const vertical = graph.orientation === "vertical";
  const first = positions[0], last = positions.at(-1)!;
  return <div className="lesson-segment-board">
    <svg viewBox={`0 0 ${width} ${height}`} style={{ maxWidth: width }} role="group" aria-labelledby={titleId}>
      <title id={titleId}>选择图上的标记位置</title>
      <line x1={first.x} y1={first.y} x2={last.x} y2={last.y} stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      {positions.map((position) => <g key={position.id} role="button" tabIndex={disabled ? -1 : 0} aria-label={`图上位置 ${position.label}`} aria-pressed={selectedIds.includes(position.id)} aria-disabled={disabled} onClick={() => { if (!disabled) onSelect(position.id); }} onKeyDown={(event) => { if (!disabled && ["Enter", " "].includes(event.key)) { event.preventDefault(); onSelect(position.id); } }}>
        <circle className="lesson-position-hit" cx={position.x} cy={position.y} r={14} fill="transparent" />
        {selectedIds.includes(position.id) ? <circle cx={position.x} cy={position.y} r={10} fill="var(--soft)" stroke="currentColor" strokeWidth={2} /> : null}
        <circle cx={position.x} cy={position.y} r={4.5} fill="currentColor" />
        <text x={position.x + (vertical ? 22 : 0)} y={position.y + (vertical ? 7 : 35)} textAnchor={vertical ? "start" : "middle"} fill="currentColor" fontSize={labelFontSize}>{position.label}</text>
      </g>)}
    </svg>
    <div className="lesson-position-buttons" role="group" aria-label="也可以用按钮选择标记位置">
      {positions.map((position) => <button key={position.id} type="button" className="btn" disabled={disabled} aria-pressed={selectedIds.includes(position.id)} aria-label={`选择位置 ${position.label}`} onClick={() => onSelect(position.id)}>{position.label}</button>)}
    </div>
  </div>;
}
