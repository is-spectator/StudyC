import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { checkedJson, extractQuestions, reviewLesson } from "../scripts/pa-lesson-review.js";

const home = new URL("../supplements/fraction-division/v1/", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, home), "utf8"));
const plan = read("plan.json"), { report, questions } = read("preflight.json");
const check = (...args: string[]) => spawnSync(process.execPath, [
  // Node 23 prints its built-in Type Stripping notice before the CLI error JSON.
  "--disable-warning=ExperimentalWarning", fileURLToPath(new URL("../scripts/check-pa-lesson.mjs", import.meta.url)), ...args,
], { encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 5000 });

it("runs the offline CI check without Tujie, model settings or credentials, and never publishes", () => {
  const result = check("--snapshot");
  expect(result.status, result.stderr).toBe(0);
  const output = JSON.parse(result.stdout);
  expect(output).toMatchObject({
    status: "snapshot_verified", publishable: false, compiler: { version: "1.2.3", commit: "ccb424d538bc52dc4e18525c9d6036f7b2fd0e7d" },
    planSha256: "36177a91db9e779988fe6f93b97b9eb2be7bf7be96236bcb06820bc7f1abcebc",
    report: { ok: true, ready: 1, total: 1, counts: { review: 0 }, audio: { clips: 12, embedded: false } },
  });
  expect(output.questions).toEqual([
    { role: "example", expression: "2/5÷1/5", answer: "2" },
    { role: "exercise1", expression: "3/8÷1/8", answer: "3" },
    { role: "exercise2", expression: "4/5÷1/10", answer: "8" },
    { role: "review", expression: "4/9÷1/9", answer: "4" },
  ]);
  expect(JSON.stringify(plan)).not.toMatch(/3\/5÷1\/10|5\/6÷1\/12|studentAnswer/);
});

it("rejects input and output overrides and a wrong checkout without falling back to a snapshot", () => {
  for (const args of [["--snapshot", "--input", "-"], ["--out", "lesson.html"], ["--compiler", "."],
    ["--compiler", fileURLToPath(new URL("../", import.meta.url))]]) {
    const run = check(...args);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(JSON.parse(run.stderr)).toMatchObject({ status: "check_failed" });
  }
});

it("requires a clean exit before trusting JSON even if a partial run printed a passing report", () => {
  const good = { status: 0, signal: null, stdout: JSON.stringify(report) };
  expect(checkedJson(good)).toEqual(report);
  for (const invalid of [{ status: 2 }, { status: 1 }, { status: null, signal: "SIGTERM" },
    { error: Error("timeout") }, { stdout: "{truncated" }, { stdout: "{}\n{}" }]) {
    expect(() => checkedJson({ ...good, ...invalid })).toThrow();
  }
});

it("extracts the four compiler results in teaching order, omitting private or extra compiler fields", () => {
  const { ok, output, audio, ...summary } = report;
  const lesson = { fraction: questions[3], course: { example: questions[0], exercises: questions.slice(1, 3) } };
  const compiled = { report: summary, data: { type: "fraction-course", readonly: true, questions: [{ lesson }] } };
  expect(extractQuestions(report, compiled)).toEqual(questions);
  expect(() => extractQuestions(report, { ...compiled, report: { ...summary, ready: 0 } })).toThrow();
  lesson.course.exercises.pop();
  expect(() => extractQuestions(report, compiled)).toThrow();
});

it("rejects grade mode, missing teaching inputs and inconsistent arithmetic, including a matching bogus answer", () => {
  for (const patch of [{ mode: "grade" }, { type: "word-problem" }, { modules: [] }, { questions: [] },
    { questions: [{ ...plan.questions[0], studentAnswer: "3" }] }]) {
    expect(() => reviewLesson({ ...plan, ...patch }, report, questions)).toThrow();
  }
  const changed = structuredClone(questions);
  changed[2].answer = "4";
  expect(() => reviewLesson(plan, report, changed)).toThrow("questions_disagree");
  const wrong = structuredClone(plan);
  wrong.modules[0].exercises[1].expression = changed[2].expression = "4/5÷1/5";
  expect(() => reviewLesson(wrong, report, changed)).toThrow("incorrect_division");
});

it("rejects failure, empty, partial, ambiguous, voiced and malformed check reports", () => {
  for (const patch of [{ ok: false }, { mode: "grade" }, { total: 0, ready: 0 }, { total: 2 },
    { counts: { review: 1, teach: 0 } }, { items: [] }, { output: "lesson.html" }, { audio: null },
    { audio: { ...report.audio, embedded: true } }, { audio: { ...report.audio, clips: 0 } }]) {
    expect(() => reviewLesson(plan, { ...report, ...patch }, questions)).toThrow();
  }
});
