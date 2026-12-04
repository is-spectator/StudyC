import { describe, expect, it } from "vitest";
import { assessLessonAnswer, lessonDraftSchema } from "../src/teaching/lesson-assessment.js";
import { EMPTY_LESSON_DRAFT, type LessonDraft } from "../src/teaching/lesson-session-contracts.js";
import { segmentGraph } from "../src/teaching/segment-counting.js";

const answer = (fields: Partial<LessonDraft> = {}): LessonDraft => lessonDraftSchema.parse({
  ...structuredClone(EMPTY_LESSON_DRAFT), ...fields,
});

describe("explanation expression is recorded without judging understanding", () => {
  it("accepts words including faithful adult transcription, without a correctness or mastery judgement", () => {
    const result = assessLessonAnswer("I03", "explanation", segmentGraph(["U", "V", "W", "X", "Y", "Z"]), answer({
      text: "我按起点检查过了，这是我的想法。", adultHelp: "access_only",
    }));
    expect(result).toEqual({ checks: { explanation: "recorded" }, analysis: null });
  });

  it.each(["UVWXYZ", "LMNOPQR"])("accepts graph-only explanation on the actual %s graph", (names) => {
    const labels = names.split("");
    const pairs: { from: string; to: string }[] = [];
    for (let from = 0; from < labels.length; from++) for (let to = from + 1; to < labels.length; to++) {
      pairs.push({ from: labels[from]!, to: labels[to]! });
    }
    const response = answer({ pairs, pairEvents: pairs.map((pair) => ({ kind: "add", ...pair })), text: "" });
    const original = structuredClone(response);
    const result = assessLessonAnswer("I03", "explanation", segmentGraph(labels), response);
    expect(result).toEqual({ checks: { explanation: "recorded" }, analysis: null });
    expect(response).toEqual(original);
    expect(Object.keys(result.checks)).toEqual(["explanation"]);
  });

  it("retains expression through an add/remove trace even when no final pair or words remain", () => {
    expect(assessLessonAnswer("I03", "explanation", segmentGraph(["U", "V", "W"]), answer({
      pairs: [], text: "", pairEvents: [
        { kind: "add", from: "U", to: "V" },
        { kind: "remove", from: "U", to: "V" },
      ],
    }))).toEqual({ checks: { explanation: "recorded" }, analysis: null });
  });

  it("does not confuse recording a partial or invalid pair with a correct explanation", () => {
    const result = assessLessonAnswer("I03", "explanation", segmentGraph(["U", "V", "W"]), answer({
      pairs: [{ from: "U", to: "U" }], text: "",
    }));
    expect(result).toEqual({ checks: { explanation: "recorded" }, analysis: null });
    expect(JSON.stringify(result)).not.toMatch(/correct|complete|mastered|掌握/);
  });

  it("leaves a blank explanation unobserved", () => {
    expect(assessLessonAnswer("I03", "explanation", segmentGraph(["U", "V", "W"]), answer({ text: "  \n\t  " })))
      .toEqual({ checks: { explanation: "unobserved" }, analysis: null });
  });

  it("does not invent explanatory expression from a total, grouping or unrelated selections alone", () => {
    const response = answer({
      total: 15, groupCounts: [{ startId: "U", count: 5 }, { startId: "V", count: 4 }],
      endpointIds: ["U", "Z"], betweenIds: ["V"], choice: "same", text: "",
    });
    expect(assessLessonAnswer("I03", "explanation", segmentGraph(["U", "V", "W", "X", "Y", "Z"]), response))
      .toEqual({ checks: { explanation: "unobserved" }, analysis: null });
  });

  it("does not add method evidence to the preceding total-only immediate answer", () => {
    const result = assessLessonAnswer("I01", "enumeration", segmentGraph(["U", "V", "W", "X", "Y", "Z"]), answer({ total: 15 }));
    expect(result.checks).toMatchObject({ coverage: "unobserved", deduplication: "unobserved", total: "correct", explanation: "unobserved" });
  });
});
