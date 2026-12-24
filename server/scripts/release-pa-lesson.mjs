#!/usr/bin/env node
// Offline lifecycle commands never run the compiler. Only prepare may contact a voice service.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { checkedJson } from "./pa-lesson-review.ts";
import { candidateSchema, describeCandidate, digest, inspectHtml, mode, pins, registry, reviewer, sha, transition, validateReport } from "./pa-release.ts";

const server = fileURLToPath(new URL("../", import.meta.url));
const source = join(server, "supplements/fraction-division/v1");
const actions = {
  init: [], prepare: ["compiler", "mode", "version"], approve: ["sha256", "reviewer"],
  activate: ["sha256"], revoke: ["sha256"], disable: [], verify: [],
};

function read(path, max = 1024 * 1024) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max || path !== realpathSync(path)) throw Error("unsafe_file");
  return readFileSync(path);
}
const readJson = path => JSON.parse(read(path).toString("utf8"));
const readPage = path => read(path, 64 * 1024 * 1024);
const writeJson = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o644, flush: true });

function verifyBytes(root, record) {
  const page = readPage(join(root, record.sha256, "index.html"));
  const { sha256, durationMs, scriptHashes } = inspectHtml(page);
  if (!isDeepStrictEqual({ sha256, durationMs, scriptHashes }, {
    sha256: record.sha256, durationMs: record.durationMs, scriptHashes: record.scriptHashes,
  })) throw Error("release_changed");
}

function prepare(root, options, index) {
  if (process.env.STUDYC_PA_TTS_AUTHORIZED !== "true" || process.env.CI) throw Error("voice_export_disabled");
  // Only the pinned PA-03 compiler requires Node 24. The registry uses the normal server runtime.
  if (process.versions.node.split(".")[0] !== "24") throw Error("requires_node_24");
  if (!isAbsolute(options.compiler) || !/^[1-9]\d{0,8}$/.test(options.version)) throw Error("invalid_candidate");
  const version = Number(options.version);
  if (index.releases.some(r => r.version === version)) throw Error("version_taken");
  const channel = mode.parse(options.mode);
  const cwd = realpathSync(options.compiler);
  const player = join(cwd, "assets/player.html");
  if (digest(read(player, 8 * 1024 * 1024)) !== pins.playerSha256) throw Error("template_changed");
  // Enforce the full PA-03 source, commit, report, and arithmetic checks first.
  const verified = checkedJson(spawnSync(process.execPath, [
    join(server, "scripts/check-pa-lesson.mjs"), "--compiler", cwd,
  ], { encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH } }));
  if (verified.status !== "compiler_verified" || verified.compiler.commit !== pins.compilerCommit
    || verified.planSha256 !== pins.planSha256) throw Error("preflight_mismatch");
  const input = read(join(source, "plan.json"));
  if (digest(input) !== pins.planSha256) throw Error("plan_changed");
  const { files } = readJson(join(source, "compiler.lock.json"));
  const env = { TUJIE_TTS: channel === "direct" ? "bailian" : "sponsored" };
  if (channel === "direct") {
    if (!process.env.DASHSCOPE_API_KEY?.trim()) throw Error("missing_release_credential");
    env.DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY;
  }
  // No endpoint, profile, arbitrary plan, voice override, or implicit keychain lookup.
  const work = mkdtempSync(join(root, ".prepare-"));
  const output = join(work, "index.html");
  try {
    const permissions = [player, ...Object.keys(files).map(name => join(cwd, name))].map(path => "--allow-fs-read=" + path);
    const run = args => checkedJson(spawnSync(process.execPath, [
      "--permission", ...permissions, "--allow-fs-read=" + work, "--allow-fs-write=" + output,
      "scripts/lesson.mjs", "--input", "-", ...args,
    ], { cwd, input, encoding: "utf8", env, timeout: 660000, maxBuffer: 256 * 1024 }));
    validateReport(run(["--check"]), verified.report, channel, null);
    validateReport(run(["--out", output]), verified.report, channel, output);
    const record = describeCandidate(readPage(output), version, channel);
    const destination = join(root, record.sha256);
    if (lstatSync(destination, { throwIfNoEntry: false })) throw Error("immutable_digest");
    writeJson(join(work, "candidate.json"), record);
    chmodSync(output, 0o444);
    chmodSync(work, 0o755);
    renameSync(work, destination);
    return { status: "pending_review", ...record };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function main([action, ...args]) {
  if (!Object.hasOwn(actions, action)) throw Error("unknown_release_command");
  const flags = ["root", ...actions[action]];
  const { values } = parseArgs({ args, options: Object.fromEntries(flags.map(key => [key, { type: "string" }])) });
  if (args.length !== flags.length * 2 || flags.some(key => !values[key])) throw Error("invalid_options");
  if (action !== "verify" && process.env.STUDYC_PA_RELEASE_AUTHORIZED !== "true") throw Error("release_disabled");
  const root = values.root;
  if (!isAbsolute(root) || resolve(root) !== root || realpathSync(dirname(root)) !== dirname(root)) throw Error("unsafe_root");
  const manifest = join(root, "registry.json");
  if (action === "init") {
    mkdirSync(root, { mode: 0o755 });
    const empty = registry.parse(readJson(join(server, "supplements/registry.json")));
    if (empty.current || empty.releases.length) throw Error("invalid_seed");
    writeJson(manifest, empty);
    return empty;
  }
  if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) throw Error("unsafe_root");
  const lock = join(root, ".release-lock");
  if (action !== "verify") mkdirSync(lock, { mode: 0o700 });
  try {
    const index = registry.parse(readJson(manifest));
    if (action === "prepare") return prepare(root, values, index);
    if (action === "verify") {
      if (index.current) verifyBytes(root, index.releases.find(r => r.sha256 === index.current));
      return { status: index.current ? "verified" : "hidden", current: index.current };
    }
    let update = { action };
    if (action === "approve") {
      // Pin the digest the reviewer actually listened to, never "the latest" directory.
      const id = sha.parse(values.sha256);
      const record = candidateSchema.parse(readJson(join(root, id, "candidate.json")));
      if (record.sha256 !== id) throw Error("review_digest_mismatch");
      verifyBytes(root, record);
      update = { action, candidate: record, reviewer: reviewer.parse(values.reviewer) };
    } else if (action !== "disable") update = { action, sha256: sha.parse(values.sha256) };
    const next = transition(index, update);
    if (action === "activate") verifyBytes(root, next.releases.find(r => r.sha256 === next.current));
    // Neither revocation nor emergency disable depends on a still-readable player.
    const pending = join(lock, randomUUID() + ".json");
    writeJson(pending, next);
    renameSync(pending, manifest);
    return { status: action, current: next.current, releases: next.releases.length };
  } finally {
    if (action !== "verify") rmSync(lock, { recursive: true, force: true });
  }
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch (error) {
  // Never relay subprocess output, paths, narration, or credentials.
  const reason = error.name === "Error" && /^[a-z_]+$/.test(error.message) ? error.message : "release_rejected";
  console.error(JSON.stringify({ status: "release_failed", reason }));
  process.exitCode = 1;
}
