#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { checkedJson, extractQuestions, reviewLesson } from "./pa-lesson-review.ts";

// Only these files can be inspected. A candidate cannot approve itself by changing its own manifest.
const directory = fileURLToPath(new URL("../supplements/fraction-division/v1/", import.meta.url));
const planSha256 = "36177a91db9e779988fe6f93b97b9eb2be7bf7be96236bcb06820bc7f1abcebc";
function pinnedFile(base, name, sha256) {
  const path = join(base, name);
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw Error("unsafe_file");
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw Error("digest_mismatch: " + name);
  return bytes;
}

function compile(base, lock, input) {
  const cwd = realpathSync(base);
  const head = spawnSync("git", ["--no-optional-locks", "rev-parse", "--verify", "HEAD"], {
    cwd, encoding: "utf8", timeout: 5000, env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: "0" },
  });
  if (head.status !== 0 || head.stdout.trim() !== lock.commit) throw Error("compiler_commit_mismatch");
  for (const [name, digest] of Object.entries(lock.files)) pinnedFile(cwd, name, digest);
  // A fresh environment keeps account preferences, model keys and NODE_OPTIONS out of both processes.
  // --check finishes before synthesis. Neither process can spawn helpers or write to disk.
  const allowed = Object.keys(lock.files).map(name => "--allow-fs-read=" + join(cwd, name));
  const run = args => checkedJson(spawnSync(process.execPath, ["--permission", ...allowed, ...args], {
    cwd, input, encoding: "utf8", env: { TUJIE_TTS: "sponsored" }, timeout: 10000, maxBuffer: 256 * 1024,
  }));
  const report = run(["scripts/lesson.mjs", "--input", "-", "--check"]);
  const compiled = run(["--input-type=module", "--eval", `
    import { readFileSync } from "node:fs";
    import { compileFractions } from "./scripts/fractions.mjs";
    const data = compileFractions(JSON.parse(readFileSync(0, "utf8")));
    process.stdout.write(JSON.stringify(data));
  `]);
  return { report, questions: extractQuestions(report, compiled) };
}

function main(args) {
  const snapshot = args.length === 1 && args[0] === "--snapshot";
  if (!snapshot && !(args.length === 2 && args[0] === "--compiler" && isAbsolute(args[1])))
    throw Error("usage: node scripts/check-pa-lesson.mjs --snapshot | --compiler /absolute/path/to/tujie-math");
  // Match the isolated compiler environment without narrowing the server test runtime.
  if (!snapshot && process.versions.node.split(".")[0] !== "24") throw Error("requires_node_24");
  const lock = JSON.parse(pinnedFile(directory, "compiler.lock.json", "37204e70a38ce402a51c8becfb564124d387336c61a58afc05e79b5b2bbecf03"));
  const input = pinnedFile(directory, "plan.json", planSha256);
  const saved = JSON.parse(pinnedFile(directory, "preflight.json", "9e7e965c0bb966b15a1cf82894987019cc3115826ecd37b20e0a75efa102cf12"));
  if (saved.compilerCommit !== lock.commit || saved.planSha256 !== planSha256) throw Error("source_mismatch");
  const { report, questions } = snapshot ? saved : compile(args[1], lock, input);
  const reviewed = reviewLesson(JSON.parse(input), report, questions);
  if (!isDeepStrictEqual({ compilerCommit: lock.commit, planSha256, ...reviewed }, saved)) throw Error("snapshot_mismatch");
  return {
    status: snapshot ? "snapshot_verified" : "compiler_verified", publishable: false,
    compiler: { name: lock.name, version: lock.version, commit: lock.commit }, planSha256, ...reviewed,
  };
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch (error) {
  // Do not echo compiler stderr, malformed values or local file paths into CI.
  const reason = error.code ?? (error.name === "Error" ? error.message : "invalid_candidate");
  console.error(JSON.stringify({ status: "check_failed", reason }));
  process.exitCode = 1;
}
