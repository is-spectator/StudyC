import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";
import { RuntimeManager } from "./manager.mjs";
import { createManagerServer } from "./main.mjs";
import { RuntimeManagerClient } from "../../server/dist/letta/runtime-manager-client.js";
const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const root = await mkdtemp(join(tmpdir(), "studyc-native-memory-"));
const key = randomBytes(32),
  port = 18986,
  client = new RuntimeManagerClient("http://127.0.0.1:" + port, key);
const a = {
    id: randomUUID(),
    user_id: randomUUID(),
    epoch: 1,
    runtime_key: randomUUID(),
  },
  b = {
    id: randomUUID(),
    user_id: randomUUID(),
    epoch: 1,
    runtime_key: randomUUID(),
  };
const projection = (epoch, version, minutes) => ({
  schemaVersion: 1,
  epoch,
  profileVersion: version,
  fields: {
    goal: "",
    dailyMinutes: minutes,
    language: "zh-CN",
    explanationStyle: "examples_first",
  },
});
let manager, server;
const report = { passed: false, checks: [], modelCalls: 0 };
async function start() {
  manager = new RuntimeManager({ ...config, stateRoot: root });
  await manager.initialise();
  server = await createManagerServer(manager, key, { port });
}
async function stop() {
  await new Promise((r) => server.close(r));
  await manager.close();
}
async function checkCopy(d, version, minutes) {
  const code = `const fs=require('fs'),assert=require('assert/strict'),x=JSON.parse(fs.readFileSync('/state/.studyc-profile.json','utf8'));assert.equal(x.payload.profileVersion,${version});assert.equal(x.payload.fields.dailyMinutes,${minutes});console.log('verified');`;
  assert.equal(
    (
      await manager.docker([
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--user",
        config.uid + ":" + config.gid,
        "--mount",
        `type=volume,src=${manager.volumeName(d)},dst=/state,readonly`,
        "--entrypoint",
        "node",
        config.image,
        "-e",
        code,
      ])
    ).trim(),
    "verified",
  );
}
try {
  await start();
  await client.prepare(a);
  await client.prepare(b);
  await client.project(a, projection(1, 1, 30));
  await client.project(b, projection(1, 1, 15));
  await checkCopy(a, 1, 30);
  await checkCopy(b, 1, 15);
  report.checks.push("hmac_signed_private_two_user_native_volume_projection");
  await client.project(a, projection(1, 2, 45));
  await assert.rejects(client.project(a, projection(1, 1, 30)), {
    code: "profile_projection_failed",
  });
  await checkCopy(a, 2, 45);
  report.checks.push("late_old_version_cannot_overwrite_newer_copy");
  await client.project(a, projection(1, 2, 45));
  await checkCopy(a, 2, 45);
  report.checks.push("same_version_hash_replay_is_idempotent");
  await stop();
  await start();
  await checkCopy(a, 2, 45);
  await checkCopy(b, 1, 15);
  report.checks.push("copies_survive_manager_restart");
  await client.retire(a);
  await assert.rejects(client.prepare(a), { code: "runtime_retired" });
  await assert.rejects(client.ensure(a), { code: "runtime_retired" });
  await assert.rejects(client.project(a, projection(1, 3, 60)), {
    code: "runtime_retired",
  });
  await checkCopy(b, 1, 15);
  report.checks.push(
    "retirement_tombstone_blocks_stale_bootstrap_and_projection_without_touching_b",
  );
  await stop();
  await start();
  await assert.rejects(client.prepare(a), { code: "runtime_retired" });
  report.checks.push("retirement_fence_survives_manager_restart");
  report.passed = true;
  await writeFile(
    resolve("docs/slim/evidence/sl-010-native-memory.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} finally {
  if (manager && !manager.closed) await stop().catch(() => {});
  for (const d of [a, b])
    await manager
      ?.docker(["volume", "rm", manager.volumeName(d)])
      .catch(() => {});
  await rm(root, { recursive: true, force: true });
}
