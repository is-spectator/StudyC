import { useId } from "react";
import type { Diagram, Fraction } from "./reviewed-classroom-api.ts";
export const fractionText = (f: Fraction) => `${f.numerator}/${f.denominator}`;
/** Draw all equal cells first, then the WHOLE outline. Hatching is not color-only. */
export function AreaGrid({ rows, columns, baseCells, selectedCells = [], label = "整块地 = 1", squareCells = false }: Pick<Diagram, "rows" | "columns" | "baseCells"> & { selectedCells?: number[]; label?: string; squareCells?: boolean }) {
  const height = squareCells ? 440 * rows / columns : 140;
  const hatch = "garden-" + useId().replace(/:/g, "");
  return <svg viewBox={`0 0 480 ${height + 60}`} role="img" aria-label={label} className="rc-area">
    <defs><pattern id={hatch} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="var(--rc-focus)"/><path d="M0 0V8" stroke="var(--rc-surface)" strokeWidth="2"/></pattern></defs>
    <text x="240" y="20" textAnchor="middle" fontSize={squareCells ? 24 : 15}>{label}</text>
    {Array.from({ length: rows * columns }, (_, i) => <rect key={i} data-cell={i} data-base={baseCells.includes(i)} data-selected={selectedCells.includes(i)} x={20 + (i % columns) * 440 / columns} y={34 + Math.floor(i / columns) * height / rows} width={440 / columns} height={height / rows} fill={selectedCells.includes(i) ? `url(#${hatch})` : baseCells.includes(i) ? "var(--rc-teal)" : "var(--rc-surface)"} stroke="var(--rc-border)" strokeWidth="1.5" />)}
    <rect data-whole-outline x="20" y="34" width="440" height={height} fill="none" stroke="var(--rc-primary)" strokeWidth="3" />
  </svg>;
}
export function GardenDecoration({ transfer = false }: { transfer?: boolean }) {
  return <svg viewBox={transfer ? "0 0 480 110" : "0 0 480 180"} role="img" aria-label={transfer ? "一整块花圃，没有数量提示" : "一块小小的种植园"} className="rc-garden">
    <rect x="10" y="20" width="460" height={transfer ? 70 : 140} rx="12" fill="var(--rc-selected)" stroke="var(--rc-border)" strokeWidth="2"/>
    {!transfer ? <>{[30, 170, 330].map((x, i) => <g key={x}><rect x={x} y="40" width={i === 1 ? 140 : 120} height="100" rx="6" fill={["var(--rc-teal)", "#bcf887", "#f5d5ff"][i]} opacity=".65"/><circle cx={x + (i === 1 ? 70 : 60)} cy="90" r="10" fill="var(--rc-focus)"/></g>)}<text x="240" y="176" textAnchor="middle" fontSize="14">一块小小的种植园</text></> : <text x="240" y="62" textAnchor="middle" fontSize="16">一整块花圃</text>}
  </svg>;
}
export function TeachingDiagram({ example, divided }: { example: { wholePortion: Fraction; partPortion: Fraction }; divided: boolean }) {
  const columns = example.wholePortion.denominator, rows = divided ? example.partPortion.denominator : 1;
  const baseCells = Array.from({ length: columns * rows }, (_, i) => i).filter(i => i % columns < example.wholePortion.numerator);
  const selectedCells = divided ? baseCells.filter(i => Math.floor(i / columns) < example.partPortion.numerator) : [];
  return <><AreaGrid rows={rows} columns={columns} baseCells={baseCells} selectedCells={selectedCells}/><div className="rc-legend"><span><i/>蔬菜地</span>{divided ? <span><i className="hatched"/>番茄</span> : null}<span><i className="empty"/>未种菜</span></div></>;
}
