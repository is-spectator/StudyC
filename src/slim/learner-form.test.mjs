import test from "node:test";
import assert from "node:assert/strict";
import { learnerDraft, parseLearnerDraft, sameLearnerDraft } from "./learner-form.ts";

const fields = {
  nickname: "", ageMonths: null, language: null, readingSupport: null,
  responseMode: null, sessionMinutes: null, learningGoal: "",
  parentDescription: "", presentationPreference: null,
};
const draft = () => learnerDraft(fields);

test("an entirely blank form creates one unknown learner rather than a zero-age default", () => {
  const parsed = parseLearnerDraft(draft());
  assert.deepEqual(parsed, { fields, errors: {} });
  assert.equal(parsed.fields.ageMonths, null);
  assert.equal(parsed.fields.sessionMinutes, null);
});

test("years and months round trip including explicit zero and the upper age bound", () => {
  for (const ageMonths of [0, 8, 12, 80, 99, 121, 1200]) {
    const form = learnerDraft({ ...fields, ageMonths });
    assert.equal(parseLearnerDraft(form).fields.ageMonths, ageMonths);
  }
  assert.equal(parseLearnerDraft({ ...draft(), ageYears: "6", ageRemainderMonths: "8" }).fields.ageMonths, 80);
  assert.equal(parseLearnerDraft({ ...draft(), ageYears: "6" }).fields.ageMonths, 72);
  assert.equal(parseLearnerDraft({ ...draft(), ageRemainderMonths: "8" }).fields.ageMonths, 8);
  assert.equal(parseLearnerDraft({ ...draft(), ageYears: "0" }).fields.ageMonths, 0);
});

test("age input rejects fractional, signed, overflow and invalid remainder months", () => {
  for (const patch of [
    { ageYears: "6.5" }, { ageYears: "-1" }, { ageYears: "1e2" },
    { ageYears: "101" }, { ageYears: "100", ageRemainderMonths: "1" },
    { ageRemainderMonths: "12" }, { ageRemainderMonths: "-1" }, { ageRemainderMonths: "1.5" },
  ]) {
    const parsed = parseLearnerDraft({ ...draft(), ...patch });
    assert.equal(parsed.fields, null, JSON.stringify(patch));
    assert.ok(Object.keys(parsed.errors).length > 0);
  }
});

test("short sessions and custom minutes do not use the old account's 15/30/45/60 enum", () => {
  for (const minutes of [5, 10, 15, 7, 22, 60]) {
    assert.equal(parseLearnerDraft({ ...draft(), sessionMinutes: String(minutes) }).fields.sessionMinutes, minutes);
  }
  for (const value of ["0", "4", "61", "5.5", "-1", "1e1"]) {
    assert.equal(parseLearnerDraft({ ...draft(), sessionMinutes: value }).fields, null);
  }
});

test("parent's original wording and optional choices survive the form unchanged", () => {
  const complete = {
    ...fields, nickname: "小禾", ageMonths: 80, language: "zh-CN", readingSupport: "adult_read",
    responseMode: "point", sessionMinutes: 8, learningGoal: "自己解释", parentDescription: "他说：我想先试。\n今天需要读题。", presentationPreference: "try_first",
  };
  assert.deepEqual(parseLearnerDraft(learnerDraft(complete)).fields, complete);
});

test("too-long parent descriptions and goals stay invalid instead of being silently truncated", () => {
  for (const key of ["learningGoal", "parentDescription"]) {
    const parsed = parseLearnerDraft({ ...draft(), [key]: "字".repeat(1001) });
    assert.equal(parsed.fields, null);
    assert.ok(parsed.errors[key]);
  }
});

test("dirty checking detects unsaved age and preference changes without changing the stored base", () => {
  const base = draft();
  assert.equal(sameLearnerDraft(base, draft()), true);
  for (const [key, value] of [["ageYears", "0"], ["sessionMinutes", "5"], ["parentDescription", "想先试"], ["presentationPreference", "try_first"]]) {
    const changed = { ...base, [key]: value };
    assert.equal(sameLearnerDraft(base, changed), false);
  }
  assert.deepEqual(base, draft());
});

test("textarea normalization preserves multiline parent wording without trimming it", () => {
  const entered = { ...draft(), nickname: " 小宁 ", learningGoal: " 目标\r\n\t下一步 ", parentDescription: " 他说：想先试。\r\n\t今天读题。 " };
  const parsed = parseLearnerDraft(entered);
  assert.equal(parsed.fields.nickname, "小宁");
  assert.equal(parsed.fields.learningGoal, " 目标\n\t下一步 ");
  assert.equal(parsed.fields.parentDescription, " 他说：想先试。\n\t今天读题。 ");
});

test("invalid controls and lone surrogates produce field errors while ordinary emoji is valid", () => {
  assert.equal(parseLearnerDraft({ ...draft(), parentDescription: "今天想先试😊\n可以读题\t代记" }).fields.parentDescription, "今天想先试😊\n可以读题\t代记");
  for (const key of ["parentDescription", "learningGoal"]) {
    for (const value of ["前\0后", "前\r后", "前\ud800后", "前\u0085后"]) {
      const parsed = parseLearnerDraft({ ...draft(), [key]: value });
      assert.equal(parsed.fields, null);
      assert.ok(parsed.errors[key]);
    }
  }
});
