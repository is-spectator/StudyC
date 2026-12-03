import { describe, expect, it } from "vitest";
import { createSegmentLessonPack, type QID, type SegmentLessonHelp } from "../src/teaching/segment-lesson-pack.js";
import { reviewedSegmentCourse } from "../src/teaching/segment-course-template.js";

const ids: QID[] = ["D01", "D02", "D03", "D04", "G01", "G02", "G03", "G04", "G05", "G06", "I01", "I02", "I03", "I04", "R01", "R02"];
const solution = (id: QID, context: "I01" | "I02" = "I01") => createSegmentLessonPack(context)[id].hints.find((help) => help.level === "E")!.text;

function displayedGroups(text: string) {
  return [...text.matchAll(/^从 (\S+) 开始：([^\n]+)，共 (\d+) 条。$/gm)].map((match) => ({
    start: match[1]!, pairs: match[2]!.split("、"), count: Number(match[3]),
  }));
}

describe("reviewed child teaching pack", () => {
  it("matches the 16 reviewed student activities, never adult judgement cases", () => {
    const pack = createSegmentLessonPack();
    expect(Object.keys(pack)).toEqual(ids);
    expect(new Set(Object.keys(pack))).toEqual(new Set(reviewedSegmentCourse().questions.map((q) => q.student.id)));
    for (const adultCase of ["R03", "X01", "X02", "X03"]) expect(pack).not.toHaveProperty(adultCase);
    expect(Object.keys(pack).filter((id) => reviewedSegmentCourse().preview.recommendedQuestionIds.includes(id))).toHaveLength(7);
    expect(Object.fromEntries(ids.map((id) => [id, pack[id].responseKind]))).toEqual({
      D01: "enumeration", D02: "endpoints", D03: "enumeration", D04: "same_segment",
      G01: "endpoints", G02: "grouping", G03: "enumeration", G04: "grouping", G05: "sum_check", G06: "enumeration",
      I01: "enumeration", I02: "enumeration", I03: "explanation", I04: "grouping", R01: "enumeration", R02: "enumeration",
    });
  });

  it("teaches G01/G02/G04 with actual exposed examples while diagnostics/new tasks start without teaching", () => {
    const pack = createSegmentLessonPack();
    expect(ids.filter((id) => pack[id].instruction !== null)).toEqual(["G01", "G02", "G04"]);
    for (const id of ["G01", "G02", "G04"] as const) {
      expect(pack[id].instruction!.level).toBe("E");
      expect(pack[id].instruction!.text).toBe(solution(id));
    }
    expect(pack.G01.instruction!.text).toContain("两端是 A 和 C");
    expect(pack.G01.instruction!.text).toContain("中间经过 B");
    expect(pack.G02.instruction!.text).toContain("AB、AC、AD");
    expect(pack.G02.instruction!.text).toContain("BC、BD");
    expect(pack.G02.instruction!.text).toContain("3＋2＋1＝6");
    expect(pack.G04.instruction!.text).toContain("不用一条一条描完");
    expect(pack.G04.instruction!.text).toContain("10＋9＋8＋7＋6＋5＋4＋3＋2＋1＝55");
    expect(ids.filter((id) => pack[id].intrinsicHelp === "P")).toEqual(["G02", "G04", "I04"]);
    for (const id of ["D01", "D02", "D03", "D04", "I01", "I02", "I03", "I04", "R01", "R02", "G05"] as const) {
      expect(pack[id].instruction).toBeNull();
    }
  });

  it("contains one strategy then one example per question, with stable unique delivery IDs and serializable fresh snapshots", () => {
    const pack = createSegmentLessonPack();
    const deliveries: SegmentLessonHelp[] = [];
    for (const activity of Object.values(pack)) {
      expect(activity.hints.map((hint) => hint.level)).toEqual(["P", "E"]);
      expect(activity.hints.every((hint) => hint.text.trim().length > 20)).toBe(true);
      deliveries.push(...activity.hints, ...(activity.instruction ? [activity.instruction] : []));
    }
    expect(new Set(deliveries.map((help) => help.id)).size).toBe(deliveries.length);
    expect(JSON.parse(JSON.stringify(pack))).toEqual(pack);
    pack.I01.hints[0]!.text = "changed by caller";
    expect(createSegmentLessonPack().I01.hints[0]!.text).not.toBe("changed by caller");
  });

  it("strategy help offers methods without giving a named missing segment or key numerical answer", () => {
    for (const activity of Object.values(createSegmentLessonPack())) {
      const hint = activity.hints[0]!;
      expect(hint.level).toBe("P");
      expect(hint.text).not.toMatch(/\d|[＝=＋+]|[A-Za-z]{2}|甲乙|乙丙|丙丁|丁戊|戊己|己庚/);
      expect(hint.text).not.toMatch(/(?:共|总共|共有|一共)\s*[一二三四五六七八九十百]/);
      expect(hint.text).not.toMatch(/(?:少了|漏了|还差|答案是)/);
    }
  });

  it.each([
    ["D03", ["K", "L", "M", "N"], [3, 2, 1], 6],
    ["G02", ["A", "B", "C", "D"], [3, 2, 1], 6],
    ["G03", ["P", "Q", "R", "S", "T"], [4, 3, 2, 1], 10],
    ["G06", ["H", "J", "K", "L", "M"], [4, 3, 2, 1], 10],
    ["I01", ["U", "V", "W", "X", "Y", "Z"], [5, 4, 3, 2, 1], 15],
    ["I02", ["L", "M", "N", "O", "P", "Q", "R"], [6, 5, 4, 3, 2, 1], 21],
    ["R01", ["甲", "乙", "丙", "丁", "戊", "己", "庚"], [6, 5, 4, 3, 2, 1], 21],
    ["R02", ["a", "b", "c", "d", "e"], [4, 3, 2, 1], 10],
  ] as const)("%s exposes exactly the correct unordered endpoint pairs and sum", (id, labels, counts, total) => {
    const text = solution(id);
    const groups = displayedGroups(text);
    expect(groups.map((group) => group.start)).toEqual(labels.slice(0, -1));
    expect(groups.map((group) => group.count)).toEqual(counts);
    const displayedPairs = groups.flatMap((group) => {
      expect(group.pairs).toHaveLength(group.count);
      expect(group.pairs.every((pair) => pair.startsWith(group.start))).toBe(true);
      return group.pairs;
    });
    // Independently check the displayed content by all unordered position pairs;
    // do not call the course's enumeration/grading helper to bless its own output.
    const expected = new Set<string>();
    for (const from of labels) for (const to of labels) {
      if (from !== to) expected.add([from, to].sort().join("|"));
    }
    const canonical = displayedPairs.map((pair) => [...pair].sort().join("|"));
    expect(new Set(canonical)).toEqual(expected);
    expect(canonical).toHaveLength(total);
    expect(new Set(canonical).size).toBe(total);
    expect(text).toContain(`合起来：${counts.join("＋")}＝${total}。`);
  });

  it("the eleven-position lesson shows all ten correct groups without demanding 55 clicks", () => {
    const text = solution("G04");
    const groups = [...text.matchAll(/^从 (\S+) 开始：[^\n]+，共 (\d+) 条。$/gm)];
    expect(groups.map((match) => match[1])).toEqual("ABCDEFGHIJ".split(""));
    expect(groups.map((match) => Number(match[2]))).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(groups.reduce((sum, match) => sum + Number(match[2]), 0)).toBe(55);
    expect(text).toContain("K 的右边没有别的标记");
    expect(text).toContain("不必把所有线段都点一遍");
  });

  it("identifies endpoints, internal marks and AB/BA correctly without treating the printed 54 as the child's own error", () => {
    expect(solution("D01")).toContain("AB、AC、BC，共 3 条");
    expect(solution("D02")).toContain("两端是 E 和 G");
    expect(solution("D02")).toContain("中间经过 F");
    expect(solution("D02")).toContain("H 在 G 的外面");
    expect(solution("D04")).toContain("同一条线段，只算一次");
    const arithmetic = solution("G05");
    expect(arithmetic).toContain("题目印出的 54 应改成 55");
    expect(arithmetic).toContain("11＋11＋11＋11＋11＝55");
    const equations = [...arithmetic.matchAll(/(\d+(?:＋\d+)*)＝(\d+)/g)];
    expect(equations.length).toBe(6);
    for (const match of equations) expect(match[1]!.split("＋").reduce((sum, term) => sum + Number(term), 0)).toBe(Number(match[2]));
    expect(arithmetic).not.toMatch(/你(?:算错|漏加|少加)|你漏了最后/);
  });

  it.each(["I01", "I02"] as const)("I03/I04 examples follow the actual %s graph, not the other immediate question", (context) => {
    const labels = context === "I01" ? ["U", "V", "W", "X", "Y", "Z"] : ["L", "M", "N", "O", "P", "Q", "R"];
    const total = context === "I01" ? 15 : 21;
    const pack = createSegmentLessonPack(context);
    for (const id of ["I03", "I04"] as const) {
      const text = solution(id, context);
      expect(displayedGroups(text).map((group) => group.start)).toEqual(labels.slice(0, -1));
      expect(text).toContain(`＝${total}。`);
      expect(text).not.toContain(context === "I01" ? "＝21" : "＝15");
      expect(pack[id].hints.every((hint) => hint.id.includes(context))).toBe(true);
      expect(pack[id].instruction).toBeNull();
    }
    expect(pack.I03.responseKind).toBe("explanation");
    expect(() => createSegmentLessonPack("R01" as "I01")).toThrow("invalid_segment_lesson_context");
  });

  it("vertical help uses top-to-bottom and child text contains no parent-only judgement, unsupported media or mastery claims", () => {
    for (const id of ["G06", "R01"] as const) {
      expect(solution(id)).toContain("从上到下");
      expect(solution(id)).not.toMatch(/向右|左端点|右边/);
      expect(createSegmentLessonPack()[id].hints[0]!.text).toContain("从上到下");
    }
    for (const activity of Object.values(createSegmentLessonPack())) {
      const texts = activity.hints.map((hint) => hint.text).concat(activity.instruction?.text ?? []);
      for (const text of texts) {
        expect(text).not.toMatch(/家长|成人|监护人|审核|记为|曝光|独立验收|C[1-5]|人格|性格|年龄适配|已掌握|你已经会|看我的手指|观看动画|点击播放/);
        expect(text).not.toMatch(/(?:你|孩子)(?:很粗心|不专注|能力差|不适合数学)/);
      }
    }
  });
});
