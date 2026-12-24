import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { candidateSchema, digest, inspectHtml, pins, registry, transition, validateReport } from "../scripts/pa-release.js";
import { checkedJson } from "../scripts/pa-lesson-review.js";
import { fractionTaskFingerprints } from "../src/market-courses/grader.js";

const server = fileURLToPath(new URL("..", import.meta.url));
const load = (file: string) => JSON.parse(readFileSync(join(server, file), "utf8"));
const empty = registry.parse(load("supplements/registry.json"));
const saved = load("supplements/fraction-division/v1/preflight.json");
const scripts = ["<script>void 1</script>", '<script type="module">void 2</script>'];
const html = (body: unknown) => Buffer.from('<script type="application/json" id="lesson-data">'
  + JSON.stringify(body) + "</script>" + scripts.join("") + "</body></html>");
const plain = { questions: [{ lesson: { course: {} } }] };
const testPins = { shell: digest(html({})), data: digest(JSON.stringify(plain)) };
function fixture() {
  // Structural RIFF test vector with an empty signal. Never an approved recording.
  const header = "524946468409000057415645666d74201000000001000100c05d000080bb0000020010006461746160090000";
  const clip = "data:audio/wav;base64," + Buffer.concat([Buffer.from(header, "hex"), Buffer.alloc(2400)]).toString("base64");
  const fields = () => ({
    narration: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [i, clip])),
    clipSeconds: Array<number>(6).fill(.05),
  });
  return { questions: [{ lesson: { course: fields(), ...fields() } }] };
}
const mock = candidateSchema.parse({
  ...inspectHtml(html(fixture()), testPins), courseId: "fraction-bottles", courseVersion: 1,
  stepId: "fraction-bottles:transfer", trigger: "value_incorrect", version: 1,
  planSha256: saved.planSha256, compilerCommit: saved.compilerCommit, playerSha256: pins.playerSha256,
  variationFingerprints: pins.variationFingerprints, audio: { provider: "bailian", mode: "sponsored", clips: 12, embedded: true },
});

it("pins all four PA-03 expressions to the market grader's semantic identity", () => {
  const course = load("course-packages/fraction-bottles/1/manifest.json");
  const raw = course.tasks.find((t: { id: string }) => t.id === "transfer");
  const parse = (s: string) => {
    const [numerator, denominator] = s.split("/").map(Number);
    return { numerator, denominator };
  };
  expect(saved.questions.map(({ expression }: { expression: string }) => {
    const [wholePortion, partPortion] = expression.split("÷").map(parse);
    return fractionTaskFingerprints({ ...raw, wholePortion, partPortion }).variationFingerprint;
  })).toEqual(mock.variationFingerprints);
});

it("accepts only the successful matching check and voiced export for each channel", () => {
  for (const channel of ["direct", "sponsored"] as const) {
    const extra = channel === "direct" ? { model: "qwen-audio-3.1-tts-plus", voice: "longanfengyue_v3.1" } : {};
    const audio = { ...saved.report.audio, mode: channel, ...extra };
    validateReport({ ...saved.report, audio }, saved.report, channel, null);
    const out = { ...saved.report, output: "/new/index.html", audio: { ...audio, embedded: true } };
    validateReport(out, saved.report, channel, out.output);
    for (const error of [{ embedded: false }, { provider: "system" }, { clips: 11 }, { mode: "local" },
      { model: "other" }, { voice: "unapproved" }]) {
      expect(() => validateReport({ ...out, audio: { ...out.audio, ...error } }, saved.report, channel, out.output)).toThrow();
    }
    for (const patch of [{ output: null }, { ok: false }, { ready: 0 }, { counts: { review: 1 } }]) {
      expect(() => validateReport({ ...out, ...patch }, saved.report, channel, out.output)).toThrow();
    }
    expect(() => checkedJson({ status: 2, signal: null, stdout: JSON.stringify(out) })).toThrow("compiler_failed");
  }
});

it("rejects a changed shell, incomplete or mismatched lecture even when the report says ready", () => {
  const valid = html(fixture());
  expect(mock.durationMs).toBe(600);
  expect(mock.scriptHashes).toHaveLength(2);
  expect(() => inspectHtml(valid)).toThrow("player_mismatch"); // fixture cannot reach the CLI
  expect(() => inspectHtml(valid.subarray(0, valid.length - 12), testPins)).toThrow();
  expect(() => inspectHtml(Buffer.concat([valid, Buffer.from("<script>1</script>")]), testPins)).toThrow();
  expect(() => inspectHtml(html({ ...fixture(), session: "private" }), testPins)).toThrow("lesson_mismatch");
  const data = fixture(), part = data.questions[0]!.lesson.course;
  part.clipSeconds[3] = 90;
  expect(() => inspectHtml(html(data), testPins)).toThrow("bad_duration");
  part.clipSeconds[3] = .05;
  part.narration[3] = "data:audio/wav;base64,QUJD";
  expect(() => inspectHtml(html(data), testPins)).toThrow("bad_clip");
  part.narration[3] = "https://invalid.example/";
  expect(() => inspectHtml(html(data), testPins)).toThrow("missing_clip");
  delete part.narration[3];
  expect(() => inspectHtml(html(data), testPins)).toThrow("missing_clips");
});

it("review never auto-activates, and rollback and revocation retain history", () => {
  expect(empty).toEqual({ schemaVersion: 1, current: null, releases: [] });
  const enable = { action: "activate", sha256: mock.sha256 } as const;
  const approve = { action: "approve", candidate: mock, reviewer: "qa-01" } as const;
  expect(() => transition(empty, enable)).toThrow("not_approved");
  const reviewed = transition(empty, approve);
  expect(reviewed.current).toBeNull();
  const first = transition(reviewed, enable);
  const newer = { ...mock, version: 2, sha256: "a".repeat(64) };
  const second = transition(transition(first, { ...approve, candidate: newer }), { ...enable, sha256: newer.sha256 });
  expect(second.current).toBe(newer.sha256);
  const reverted = transition(second, enable);
  expect(reverted.current).toBe(mock.sha256);
  expect(transition(reverted, { action: "disable" }).current).toBeNull();
  const revoked = transition(reverted, { action: "revoke", sha256: mock.sha256 });
  expect(revoked.current).toBeNull();
  expect(revoked.releases.map(r => r.status)).toEqual(["revoked", "approved"]);
  expect(() => transition(revoked, enable)).toThrow();
  expect(() => transition(revoked, approve)).toThrow();
  expect(() => transition(first, { ...approve, candidate: { ...newer, version: 1 } })).toThrow();
  expect(first.releases).toHaveLength(1);
});

it("rejects false claims of approval, invalid metadata and unpinned content", () => {
  for (const patch of [{ planSha256: "0".repeat(64) }, { playerSha256: "" }, { stepId: "other" },
    { durationMs: 0 }, { audio: { ...mock.audio, embedded: false } }, { audio: { ...mock.audio, mode: "direct" } },
    { variationFingerprints: [...mock.variationFingerprints].reverse() }, { scriptHashes: [] }, { token: "secret" }])
    expect(candidateSchema.safeParse({ ...mock, ...patch }).success).toBe(false);
  expect(registry.safeParse({ ...empty, current: mock.sha256, releases: [{ ...mock, status: "approved" }] }).success).toBe(false);
});

it("guards CLI writes, network, unknown options, redirects and unauthorized switching", () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "pa-release-")));
  const root = join(temp, "bundle"), manifest = join(root, "registry.json");
  const run = (args: string[], authorized = true) => spawnSync(process.execPath,
    ["--disable-warning=ExperimentalWarning", join(server, "scripts/release-pa-lesson.mjs"), ...args],
    { encoding: "utf8", env: { CI: "true", STUDYC_PA_RELEASE_AUTHORIZED: String(authorized) } });
  try {
    const init = ["init", "--root", root];
    expect(run(init, false).status).toBe(1);
    expect(run(init).status).toBe(0);
    expect(run(init).status).toBe(1);
    const before = readFileSync(manifest);
    const result = run(["verify", "--root", root], false);
    expect(JSON.parse(result.stdout)).toEqual({ status: "hidden", current: null });
    const prepare = ["prepare", "--root", root, "--mode", "sponsored", "--version", "1", "--compiler", temp];
    expect(JSON.parse(run(prepare).stderr).reason).toBe("voice_export_disabled");
    expect(run([...prepare, "--input", "other"]).status).toBe(1);
    expect(run(["activate", "--root", root, "--sha256", mock.sha256]).status).toBe(1);
    symlinkSync(temp, join(root, mock.sha256));
    writeFileSync(join(temp, "candidate.json"), JSON.stringify(mock));
    expect(run(["approve", "--root", root, "--sha256", mock.sha256, "--reviewer", "qa"]).status).toBe(1);
    expect(readFileSync(manifest)).toEqual(before);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}, 30000);
