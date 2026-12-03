import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
assert.equal(process.version, "v24.22.1");
const image = process.argv[2],
  secrets = process.argv[3];
assert(/^sha256:[a-f0-9]{64}$/.test(image ?? ""));
assert(secrets?.startsWith("/"));
process.umask(0o077);
const results = [];
async function run(extra, killAtFault = false) {
  const child = spawn(
    process.execPath,
    [
      "services/letta-runtime-manager/verify-executor.mjs",
      image,
      "--bailian-secrets",
      secrets,
      ...extra,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let wire = "",
    root,
    killed = false,
    bytes = 0;
  const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > 65536) {
      child.kill("SIGKILL");
      return;
    }
    wire += chunk.toString();
    for (const line of wire.split("\n")) {
      try {
        const event = JSON.parse(line);
        if (event.root) root = event.root;
        if (event.fault_ready && killAtFault && !killed) {
          killed = true;
          child.kill("SIGKILL");
        }
      } catch {}
    }
  });
  // Private child errors are preserved in its own report, never copied to a public log.
  child.stderr.resume();
  const code = await new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  clearTimeout(timer);
  if (killAtFault) {
    assert(killed && code.signal === "SIGKILL", "fault window was not reached");
    assert(root);
    return root;
  }
  assert.equal(
    code.code,
    0,
    "recovery failed; inspect private scenario report",
  );
  return JSON.parse(await readFile(resolve(root, "report.json"), "utf8"));
}
try {
  for (const fault of [
    "before_send",
    "after_send",
    "after_accept",
    "terminal_persisted",
    "business_committed",
  ]) {
    const root = await run(["--fault=" + fault], true);
    const recovery = await run(["--recover-root=" + root]);
    assert(recovery.passed);
    results.push({ fault, passed: true, ...recovery.recovery });
    console.log(
      JSON.stringify({ fault, passed: true, recovery: recovery.recovery }),
    );
  }
} catch (error) {
  console.log(
    JSON.stringify({
      passed: false,
      completed: results.length,
      code: "fault_acceptance_failed",
    }),
  );
  process.exitCode = 1;
}
const report = {
  schemaVersion: 1,
  passed: results.length === 5,
  scenarios: results,
};
await writeFile(
  ".local/letta-spike/fault-acceptance.json",
  JSON.stringify(report, null, 2),
);
console.log(
  JSON.stringify({ passed: report.passed, scenarios: results.length }),
);
