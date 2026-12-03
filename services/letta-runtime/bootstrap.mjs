import { spawn } from "node:child_process";
import { appendFileSync, statSync } from "node:fs";
let debugBytes = 0;
try {
  debugBytes = statSync("/state/runtime-private.log").size;
} catch {}
const capture = (bytes) => {
  const part = Buffer.from(bytes).subarray(0, Math.max(0, 65536 - debugBytes));
  debugBytes += part.length;
  if (part.length)
    try {
      appendFileSync("/state/runtime-private.log", part, { mode: 0o600 });
    } catch {}
};
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire("/opt/studyc-letta-spike/package.json"),
  cli = require.resolve("@letta-ai/letta-code");
let server;
const launch = (args) =>
  spawn(process.execPath, [cli, ...args], {
    cwd: "/state/workspace",
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
try {
  const status = await readFile("/proc/self/status", "utf8");
  if (
    process.getuid() === 0 ||
    !/^CapBnd:\s+0+$/m.test(status) ||
    !/^CapEff:\s+0+$/m.test(status) ||
    !/^NoNewPrivs:\s+1$/m.test(status)
  )
    throw Error();
  if (
    !/^http:\/\/\d{1,3}(?:\.\d{1,3}){3}:\d{4,5}\/v1$/.test(
      process.env.STUDYC_INFERENCE_URL ?? "",
    )
  )
    throw Error();
  const token = (await readFile("/state/.inference-token", "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error();
  await mkdir("/state/cache", { recursive: true, mode: 0o700 });
  await mkdir("/state/workspace", { recursive: true, mode: 0o700 });
  await new Promise((resolve, reject) => {
    const p = launch([
      "connect",
      "openai-compatible",
      "--base-url",
      process.env.STUDYC_INFERENCE_URL,
      "--api-key",
      token,
    ]);
    p.stdout.on("data", capture);
    p.stderr.on("data", capture);
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(Error());
    }, 15000);
    p.on("error", reject);
    p.on("exit", (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(Error());
    });
  });
  server = launch([
    "server",
    "--backend",
    "local",
    "--listen",
    "ws://0.0.0.0:4500",
    "--ws-auth",
    "capability-token",
    "--ws-token-file",
    "/state/.control-token",
  ]);
  // Only a fixed readiness event is exposed. Raw CLI/provider logs stay private.
  server.stdout.on("data", (bytes) => {
    if (
      String(bytes).includes("WebSocket:") ||
      String(bytes).includes("Listening on")
    )
      console.log(JSON.stringify({ event: "app_server_listening" }));
  });
  server.stderr.on("data", capture);
  server.on("error", () => {
    console.error(JSON.stringify({ event: "app_server_failed" }));
    process.exitCode = 1;
  });
  server.on("exit", (code) => process.exit(code === 0 ? 0 : 1));
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => server.kill("SIGTERM"));
} catch {
  console.error(JSON.stringify({ event: "runtime_bootstrap_failed" }));
  if (server) server.kill("SIGTERM");
  process.exit(1);
}
