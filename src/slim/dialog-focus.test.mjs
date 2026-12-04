import test from "node:test";
import assert from "node:assert/strict";
import { nextDialogFocus } from "./dialog-focus.ts";

test("dialog Tab wraps forward and Shift+Tab wraps backward without leaving its active stops", () => {
  const stops = ["close", "nickname", "age", "time", "details", "cancel"];
  let active = stops[0];
  for (let count = 0; count < 20; count += 1) {
    active = nextDialogFocus(stops, active, false);
    assert.ok(stops.includes(active));
  }
  assert.equal(nextDialogFocus(stops, "cancel", false), "close");
  assert.equal(nextDialogFocus(stops, "close", true), "cancel");
});

test("removed or disabled previous focus re-enters the current sequence rather than the page", () => {
  const stops = ["close", "retry"];
  assert.equal(nextDialogFocus(stops, "removed-submit", false), "close");
  assert.equal(nextDialogFocus(stops, "removed-submit", true), "retry");
  assert.equal(nextDialogFocus(stops, null, false), "close");
});

test("a single available close button stays focused in either direction", () => {
  assert.equal(nextDialogFocus(["close"], "close", false), "close");
  assert.equal(nextDialogFocus(["close"], "close", true), "close");
  assert.equal(nextDialogFocus([], null, false), undefined);
});
