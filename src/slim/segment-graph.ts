import { AuthApiError } from "../auth/api.ts";

export type SegmentGraph = {
  orientation: "horizontal" | "vertical";
  positions: { id: string; label: string; offset: number }[];
};
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function invalid(): never { throw new AuthApiError("invalid_response", "课程题图不完整，请重新读取核对。"); }
export function parseSegmentGraph(value: unknown): SegmentGraph | null {
  if (value === null) return null;
  if (!object(value) || !["horizontal", "vertical"].includes(String(value.orientation)) ||
      !Array.isArray(value.positions) || value.positions.length < 3 || value.positions.length > 12) return invalid();
  const ids = new Set<string>(), labels = new Set<string>();
  let previousOffset = -1;
  const positions = value.positions.map((position) => {
    if (!object(position) || typeof position.id !== "string" || position.id.length > 32 || !/^[\p{L}\p{N}_-]+$/u.test(position.id) ||
        typeof position.label !== "string" || !position.label || position.label.length > 20 || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(position.label) ||
        ids.has(position.id) || labels.has(position.label) || typeof position.offset !== "number" || !Number.isFinite(position.offset) ||
        position.offset < 0 || position.offset > 1 || position.offset <= previousOffset) return invalid();
    ids.add(position.id); labels.add(position.label); previousOffset = position.offset;
    return { id: position.id, label: position.label, offset: position.offset };
  });
  return { orientation: value.orientation as SegmentGraph["orientation"], positions };
}

export function segmentGraphLayout(graph: SegmentGraph) {
  const vertical = graph.orientation === "vertical";
  // One-character labels in the reviewed course remain at least 12px even
  // inside a 192px-wide mobile figure, without changing the supplied offsets.
  const width = vertical ? 220 : 320;
  const height = vertical ? Math.max(260, (graph.positions.length - 1) * 48 + 64) : 112;
  return {
    width, height, labelFontSize: 20,
    positions: graph.positions.map((position) => ({
      ...position,
      x: vertical ? 72 : 20 + position.offset * (width - 40),
      y: vertical ? 32 + position.offset * (height - 64) : 42,
    })),
  };
}
