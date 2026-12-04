#!/usr/bin/env node
/** Explicit loopback-only acceptance environment. Never uses production accounts or DB. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
  constants,
} from "node:fs";
const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
if (
  args.length !== 0 &&
  (args.length !== 2 ||
    !["--planplan-config", "--bailian-secrets", "--letta-config"].includes(
      args[0],
    ) ||
    !args[1].startsWith("/"))
) {
  console.error(
    "Usage: npm run slim -- [--planplan-config /absolute/private/OpenRouter.env | --bailian-secrets /absolute/private/bailian.json | --letta-config /absolute/private/local-letta.json]",
  );
  process.exit(2);
}
const env = {
  ...process.env,
  NODE_ENV: "development",
  STUDYC_LOCAL_ACCEPTANCE: "1",
  STUDYC_SLIM: "1",
  VITE_LOCAL_ACCEPTANCE: "1",
  STUDYC_LETTA_ENABLED: args[0] === "--letta-config" ? "true" : "false",
  STUDYC_LETTA_GATEWAY_EMBEDDED:
    args[0] === "--letta-config" ? "true" : "false",
};
function localPort(name, fallback) {
  const value = env[name];
  if (value === undefined) return fallback;
  if (!/^[1-9]\d{3,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535) throw new Error(`Invalid ${name}`);
  return Number(value);
}
const apiPort = localPort('STUDYC_LOCAL_PORT', 18791);
const webPort = localPort('STUDYC_LOCAL_WEB_PORT', 5190);
delete env.VITE_AUTH_MODE;
const children = [];
let stopped = false;
function stop(code = 0) {
  if (stopped) return;
  stopped = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
    process.exit(code);
  }, 12_000).unref();
  Promise.all(
    children.map(
      (child) =>
        new Promise((done) =>
          child.exitCode !== null ? done() : child.once("exit", done),
        ),
    ),
  ).then(() => process.exit(code));
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop());
function launch(command, childArgs) {
  const child = spawn(command, childArgs, { cwd: root, env, stdio: "inherit" });
  children.push(child);
  child.on("error", () => stop(1));
  child.on("exit", (code) => {
    if (!stopped) stop(code ?? 1);
  });
}
if (args[0] === "--letta-config") {
  let config;
  try {
    const fd = openSync(
      args[1],
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 16384 || (stat.mode & 0o077) !== 0)
        throw Error();
      config = JSON.parse(readFileSync(fd, "utf8"));
    } finally {
      closeSync(fd);
    }
    if (
      !Number.isInteger(config.port) ||
      config.port < 1024 ||
      config.port > 65535
    )
      throw Error();
  } catch {
    console.error("Invalid private local Letta configuration");
    process.exit(2);
  }
  launch(process.execPath, [
    resolve(root, "services/letta-runtime-manager/main.mjs"),
    "--config",
    args[1],
  ]);
  let ready = false;
  for (let i = 0; i < 60 && !stopped; i++) {
    try {
      const response = await fetch(
        "http://127.0.0.1:" + config.port + "/internal/runtimes/ensure",
        { method: "POST", body: "{}", signal: AbortSignal.timeout(500) },
      );
      const json = await response.json();
      if (
        response.status === 403 &&
        json.error?.code === "manager_auth_failed"
      ) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) stop(1);
}
if (!stopped)
  launch(process.execPath, [
    resolve(root, "server/node_modules/tsx/dist/cli.mjs"),
    "server/scripts/local-dev.ts",
    ...args,
  ]);
let healthy = false;
for (let i = 0; i < 100 && !stopped; i++) {
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/readyz`, {
      signal: AbortSignal.timeout(500),
    });
    const body = await response.json();
    if (response.ok && body.release === "local-acceptance") {
      healthy = true;
      break;
    }
  } catch {
    /* Wait for the local child only. */
  }
  await new Promise((done) => setTimeout(done, 300));
}
if (!healthy) stop(1);
else
  launch(process.execPath, [
    resolve(root, "node_modules/vite/bin/vite.js"),
    "--host",
    "127.0.0.1",
    "--port",
    String(webPort),
    "--strictPort",
  ]);
