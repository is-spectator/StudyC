/**
 * Reviewed child-facing teaching for the fixed segment-counting v1 course.
 * Text is rendered beside the current question graph; it does not assume an
 * animation, pointer highlight, parent improvisation or a model-generated turn.
 * The session service freezes this serializable pack and owns issue/ack/help
 * accounting. Nothing here grades an attempt or updates a learner's state.
 */
export type QID = "D01" | "D02" | "D03" | "D04" | "G01" | "G02" | "G03" | "G04" | "G05" | "G06" | "I01" | "I02" | "I03" | "I04" | "R01" | "R02";
export type SegmentQuestionId = QID;
export type SegmentResponseKind = "enumeration" | "endpoints" | "same_segment" | "grouping" | "sum_check" | "explanation";
export interface SegmentLessonHelp { id: string; level: "P" | "E"; text: string }
export interface SegmentLessonStep {
  responseKind: SegmentResponseKind;
  instruction: SegmentLessonHelp | null;
  hints: SegmentLessonHelp[];
  intrinsicHelp: "P" | null;
}

const enumerationStrategy = "可以先固定一个起点，只向它右边的标记找另一端，再依次换起点。每找到不同的一对，就记下来，检查有没有漏掉或重复。";
const verticalStrategy = "先固定上面的一个标记，只向它下面的标记找另一端。按从上到下的顺序换起点，再检查有没有漏掉或重复。";
const groupingStrategy = "先对照图，找清每个起点这一组能连向哪些标记。把各组数量分别记好，再相加；加过一项就作一个小记号。";
const identificationStrategy = "先读清线段的名字，再在图上找名字对应的位置。沿这部分走一遍，分清哪里开始、哪里结束，哪些标记在中间。";

/** All labels are from the reviewed, fixed course, never uploaded input. */
function groupedExample(labels: string[], vertical = false, listPairs = true): string {
  const direction = vertical ? "从上到下" : "从左到右";
  const otherSide = vertical ? "下面" : "右边";
  const counts = labels.slice(0, -1).map((_, i) => labels.length - i - 1);
  const rows = labels.slice(0, -1).map((start, i) => {
    const ends = labels.slice(i + 1);
    return listPairs
      ? `从 ${start} 开始：${ends.map((end) => start + end).join("、")}，共 ${ends.length} 条。`
      : `从 ${start} 开始：另一端只选它${otherSide}的标记，共 ${ends.length} 条。`;
  });
  const total = counts.reduce((sum, count) => sum + count, 0);
  return [
    `我们按${direction}的顺序换起点，另一端只选起点${otherSide}的标记。`,
    rows.join("\n"),
    `${labels.at(-1)} 的${otherSide}没有别的标记，不再找到新的线段。`,
    `合起来：${counts.join("＋")}＝${total}。`,
    "每条线段放在较前面那个端点所在的一组。每个起点都检查过，就不会漏掉；只往这个方向找，也不会把同一条倒过来再算一次。",
  ].join("\n\n");
}

function step(id: QID, responseKind: SegmentResponseKind, strategy: string, example: string, options: {
  instruction?: string;
  intrinsicHelp?: "P";
  context?: "I01" | "I02";
} = {}): SegmentLessonStep {
  const prefix = options.context ? `${id}-${options.context}` : id;
  return {
    responseKind,
    instruction: options.instruction ? { id: `${prefix}-instruction-v1`, level: "E", text: options.instruction } : null,
    hints: [
      { id: `${prefix}-strategy-v1`, level: "P", text: strategy },
      { id: `${prefix}-example-v1`, level: "E", text: example },
    ],
    intrinsicHelp: options.intrinsicHelp ?? null,
  };
}

export function createSegmentLessonPack(contextQuestionId: "I01" | "I02" = "I01"): Record<QID, SegmentLessonStep> {
  if (contextQuestionId !== "I01" && contextQuestionId !== "I02") throw Error("invalid_segment_lesson_context");

  const g01 = [
    "看图里从 A 一直到 C 的这部分：它从 A 开始，在 C 结束，中间经过 B。",
    "这一整条仍是线段 AC。我们这次选的两端是 A 和 C；经过中间的 B，没有把两端换掉。",
    "你可以沿着图描出 AC，再指指它的两端和中间的 B。",
  ].join("\n\n");
  const g02 = [
    "这次一起学一个有顺序的找法。图里中间有标记，也能选两端连成一条较长的线段。",
    groupedExample(["A", "B", "C", "D"]),
    "例如，AC 放在 A 这一组。CA 还是同一对端点，不要再收一次。你可以对照图，把各组记下来。",
  ].join("\n\n");
  const g04 = [
    "这张图是样板原题的重绘。字母只是给标记位置起的名字，我们可以分组数，不用一条一条描完。",
    groupedExample("ABCDEFGHIJK".split(""), false, false),
    "先看每组条数，再把它们相加。不必把所有线段都点一遍。",
  ].join("\n\n");
  const i01 = groupedExample(["U", "V", "W", "X", "Y", "Z"]);
  const i02 = groupedExample(["L", "M", "N", "O", "P", "Q", "R"]);
  const contextExample = contextQuestionId === "I01" ? i01 : i02;

  return {
    D01: step("D01", "enumeration", enumerationStrategy,
      "这幅图里有 AB、AC、BC，共 3 条。\n\nAC 从 A 一直到 C，中间经过 B，也是一条线段。每次选的两端不同，就要看看是不是另一条；同一对两端换着叫名字，不要再算一次。"),
    D02: step("D02", "endpoints", identificationStrategy,
      "线段 EG 从 E 开始，在 G 结束，所以它的两端是 E 和 G。\n\n从 E 沿着线走到 G，中间经过 F。H 在 G 的外面，不在线段 EG 里。你可以对照图指出这些位置。"),
    D03: step("D03", "enumeration", enumerationStrategy, groupedExample(["K", "L", "M", "N"])),
    D04: step("D04", "same_segment",
      "请在图上沿这两个名字各描一遍。比较两次描到的位置，再判断它们是不是不同的线段。",
      "从 A 到 B，和从 B 到 A，描到的是图里同一部分。\n\nAB 和 BA 的两端仍然是 A、B，只是名字的顺序反了，所以它们是同一条线段，只算一次。小宁说它们是两条不同线段，这个说法不对。"),
    G01: step("G01", "endpoints", identificationStrategy, g01, { instruction: g01 }),
    G02: step("G02", "grouping", groupingStrategy, g02, { instruction: g02, intrinsicHelp: "P" }),
    G03: step("G03", "enumeration",
      "标记之间的距离不一样，仍然按标记位置选两端。给起点排好顺序，每对位置只记录一次，再检查有没有遗漏。",
      ["间距不相等，也可以用同样的端点分组方法。", groupedExample(["P", "Q", "R", "S", "T"])].join("\n\n")),
    G04: step("G04", "grouping", groupingStrategy, g04, { instruction: g04, intrinsicHelp: "P" }),
    G05: step("G05", "sum_check",
      "先留下你自己的计算过程。可以逐项相加，每加过一项就作个小记号，再核对有没有把每一项都加进去。",
      [
        "我们检查的是题目印出的算式，先把这些数配成容易核对的几组。",
        "10＋1＝11；9＋2＝11；8＋3＝11；7＋4＝11；6＋5＝11。",
        "再相加：11＋11＋11＋11＋11＝55。",
        "所以题目印出的 54 应改成 55。这次只核对加法，不用重新数图。",
      ].join("\n\n")),
    G06: step("G06", "enumeration", verticalStrategy, groupedExample(["H", "J", "K", "L", "M"], true)),
    I01: step("I01", "enumeration", enumerationStrategy, i01),
    I02: step("I02", "enumeration", enumerationStrategy, i02),
    I03: step("I03", "explanation",
      "想想你记录线段时用了什么顺序。可以指着图，说明哪些选择已经找过，怎样检查同一对位置没有再收一次。",
      [
        "下面是一种说明方法。可以对照刚才那幅图看，不用逐字背下来。",
        contextExample,
        "你也可以用自己的记录或指图，说明你怎样找全、怎样检查重复。",
      ].join("\n\n"), { context: contextQuestionId }),
    I04: step("I04", "grouping", groupingStrategy,
      ["先看各组条数，再单独核对相加。对照刚才那幅图：", contextExample].join("\n\n"),
      { intrinsicHelp: "P", context: contextQuestionId }),
    R01: step("R01", "enumeration", verticalStrategy, groupedExample(["甲", "乙", "丙", "丁", "戊", "己", "庚"], true)),
    R02: step("R02", "enumeration",
      "先看清各个标记位置，不按看起来长不长来猜条数。给起点排好顺序，每对位置只记录一次，再检查有没有遗漏。",
      groupedExample(["a", "b", "c", "d", "e"])),
  };
}
