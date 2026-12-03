import { useId } from "react";
import { segmentGraphLayout, type SegmentGraph } from "./segment-graph";

/** Read-only figure; no answers, pair enumeration or automatic de-duplication. */
export default function SegmentDiagram({ graph, caption }: { graph: SegmentGraph; caption?: string }) {
  const labelId = useId(), { width, height, labelFontSize, positions } = segmentGraphLayout(graph);
  const first = positions[0], last = positions.at(-1)!;
  const vertical = graph.orientation === "vertical";
  return <figure className={`segment-diagram${vertical ? " is-vertical" : ""}`}>
    <svg viewBox={`0 0 ${width} ${height}`} style={{ maxWidth: width }} role="img" aria-labelledby={labelId}>
      <title id={labelId}>{caption ? `${caption}：` : ""}{vertical ? "竖直" : "水平"}线段图，标记位置按顺序为{positions.map((position) => position.label).join("、")}</title>
      <line x1={first.x} y1={first.y} x2={last.x} y2={last.y} stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      {positions.map((position) => <g key={position.id}>
        <circle cx={position.x} cy={position.y} r={4.5} fill="currentColor" />
        <text x={position.x + (vertical ? 22 : 0)} y={position.y + (vertical ? 7 : 35)} textAnchor={vertical ? "start" : "middle"} fill="currentColor" fontSize={labelFontSize}>{position.label}</text>
      </g>)}
    </svg>
    <figcaption>{caption ? `${caption} · ` : ""}标记位置：{positions.map((position) => position.label).join("、")}</figcaption>
  </figure>;
}
