import test from "node:test";
import assert from "node:assert/strict";
import { parseSegmentGraph, segmentGraphLayout } from "./segment-graph.ts";
const graph = (labels, offsets = labels.map((_, index) => index / (labels.length - 1)), orientation = "horizontal") => ({ orientation, positions: labels.map((label, index) => ({ id: label, label, offset: offsets[index] })) });

test("the eleven-position original has eleven separated labeled marks within a padded figure", () => {
  const input = parseSegmentGraph(graph("ABCDEFGHIJK".split("")));
  const layout = segmentGraphLayout(input);
  assert.equal(layout.positions.length, 11);
  assert.equal(layout.positions[0].label, "A"); assert.equal(layout.positions.at(-1).label, "K");
  assert.equal(layout.positions[0].x, 20); assert.equal(layout.positions.at(-1).x, layout.width - 20);
  for (let index = 1; index < layout.positions.length; index++) {
    assert.ok(layout.positions[index].x - layout.positions[index - 1].x > layout.labelFontSize);
    assert.equal(layout.positions[index].y, layout.positions[0].y);
  }
});

test("a narrow mobile figure keeps all eleven or twelve single-character labels readable and separated", () => {
  const narrowFigureWidth = 192;
  for (const labels of ["ABCDEFGHIJK".split(""), "ABCDEFGHIJKL".split("")]) {
    const layout = segmentGraphLayout(parseSegmentGraph(graph(labels)));
    const scale = narrowFigureWidth / layout.width;
    const renderedFontSize = layout.labelFontSize * scale;
    assert.ok(renderedFontSize >= 12, `rendered labels were only ${renderedFontSize}px`);
    for (let index = 0; index < layout.positions.length; index++) {
      const position = layout.positions[index];
      // Reserve a full em for each one-character glyph, including wide letters.
      assert.ok((position.x - layout.labelFontSize / 2) * scale >= 0);
      assert.ok((position.x + layout.labelFontSize / 2) * scale <= narrowFigureWidth);
      if (index) {
        const gap = (position.x - layout.positions[index - 1].x) * scale;
        assert.ok(gap >= renderedFontSize + 3, `mobile labels would overlap at ${gap}px`);
      }
    }
  }
});

test("the closest unequal P/Q marks also retain readable labels without changing their gap ratio", () => {
  const layout = segmentGraphLayout(parseSegmentGraph(graph(["P", "Q", "R", "S", "T"], [0, 3 / 28, 11 / 28, 16 / 28, 1])));
  const scale = 192 / layout.width;
  const smallestGap = Math.min(...layout.positions.slice(1).map((position, index) => position.x - layout.positions[index].x));
  assert.ok(smallestGap * scale >= layout.labelFontSize * scale + 3);
});

test("unequal intervals are preserved instead of visually teaching an equal-spacing requirement", () => {
  const input = parseSegmentGraph(graph(["P", "Q", "R", "S", "T"], [0, 3 / 28, 11 / 28, 16 / 28, 1]));
  const points = segmentGraphLayout(input).positions;
  const distances = points.slice(1).map((point, index) => point.x - points[index].x);
  assert.ok(new Set(distances.map((distance) => distance.toFixed(3))).size > 1);
  assert.ok(Math.abs(distances[0] / distances[1] - 3 / 8) < 0.00001);
});

test("vertical graphs preserve top-to-bottom order and leave room for Chinese labels", () => {
  const input = parseSegmentGraph(graph(["甲", "乙", "丙", "丁", "戊", "己", "庚"], undefined, "vertical"));
  const layout = segmentGraphLayout(input);
  assert.ok(layout.height > layout.width);
  for (let index = 1; index < layout.positions.length; index++) {
    assert.equal(layout.positions[index].x, layout.positions[0].x);
    assert.ok(layout.positions[index].y > layout.positions[index - 1].y);
  }
});

test("invalid geometry, repeated labels and non-increasing marks cannot become a rendered figure", () => {
  assert.equal(parseSegmentGraph(null), null);
  for (const value of [
    undefined, { orientation: "diagonal", positions: [] }, graph(["A", "B"]),
    graph(["A", "A", "C"]), graph(["A", "B", "C"], [0, 0, 1]),
    graph(["A", "B", "C"], [0, 1.2, 1]), graph(["A", "B", "C"], [0, NaN, 1]),
    graph(["A", "B\n", "C"]),
  ]) assert.throws(() => parseSegmentGraph(value), { code: "invalid_response" });
});
