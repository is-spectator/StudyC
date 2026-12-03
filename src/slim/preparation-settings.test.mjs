import test from "node:test";
import assert from "node:assert/strict";
import { initialPreparationSettings, parsePreparationSettingsDraft, validPreparationSettings, validChildLessonChoice, learnerAgeLabel } from "./preparation-settings.ts";
test("preparation does not assume an adult is present and unknown card time gets an editable ten-minute suggestion", () => {
  const initial = initialPreparationSettings({ sessionMinutes: null });
  assert.equal(initial.adultAvailability, ""); assert.equal(initial.sessionMinutes, "10"); assert.equal(parsePreparationSettingsDraft(initial), null);
  assert.equal(parsePreparationSettingsDraft({ ...initial, adultAvailability: "none", sessionMinutes: "5" }).sessionMinutes, 5);
});
test("exact current settings reject unknown authority and impossible time without converting an empty field to zero", () => {
  const value = { adultAvailability: "present", sessionMinutes: 10, diagnosticMode: "take", presentationPreference: "unspecified", expressionPreference: "unspecified" };
  assert.equal(validPreparationSettings(value), true);
  for (const change of [{ sessionMinutes: 4 }, { sessionMinutes: 61 }, { sessionMinutes: 5.5 }, { diagnosticMode: "mastered" }, { adultAvailability: "read_only" }, { presentationPreference: "example_first" }, { expressionPreference: "write" }, { learnerId: "authority" }]) assert.equal(validPreparationSettings({ ...value, ...change }), false);
  for (const text of ["", "0", " 5", "5.0", "1e1"]) assert.equal(parsePreparationSettingsDraft({ ...initialPreparationSettings(), adultAvailability: "present", sessionMinutes: text }), null);
});
test("child choices are optional, use the final enums and cannot carry a new skill or learner", () => {
  assert.equal(validChildLessonChoice({}), true); assert.equal(validChildLessonChoice({ presentationPreference: "show_first", expressionPreference: "point" }), true);
  for (const value of [{ presentationPreference: "example_first" }, { expressionPreference: "write" }, { mastery: "passed" }, null, []]) assert.equal(validChildLessonChoice(value), false);
});
test("age is concise factual presentation; unknown stays unknown and exact years omit zero months", () => {
  assert.equal(learnerAgeLabel(null), "年龄未填"); assert.equal(learnerAgeLabel(80), "6岁8个月"); assert.equal(learnerAgeLabel(96), "8岁"); assert.equal(learnerAgeLabel(0), "0岁");
});
