import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import WebSocket, { WebSocketServer } from "ws";
import {
  readFile,
  mkdir,
  readdir,
  writeFile,
  open,
  cp,
  rename,
} from "node:fs/promises";
import { constants } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { LettaAgentClient } from "@letta-ai/letta-agent-sdk";
process.umask(0o077);
const args = process.argv.slice(2);
if (!args.includes("--run")) {
  console.log(
    "Use Node 24.22.1 probe.mjs --run --secrets /private/bailian.json --state-root /private/spike-state",
  );
  process.exit(0);
}
assert.equal(process.version, "v24.22.1");
assert([5, 6].includes(args.length));
if (args.length === 6) assert.equal(args[5], "--restore-only");
assert.equal(args[0], "--run");
assert.equal(args[1], "--secrets");
assert.equal(args[3], "--state-root");
assert(args[2].startsWith("/") && args[4].startsWith("/"));
const root = resolve(args[4]);
await mkdir(root, { recursive: true, mode: 0o700 });
const marker = resolve(root, 'spike-only.json');
try {
  assert.equal(JSON.parse(await readFile(marker, 'utf8')).kind, 'studyc-letta-synthetic-spike-v1');
} catch (error) {
  if (error.code !== 'ENOENT') throw Error('Invalid isolated spike directory');
  if ((await readdir(root)).length) throw Error('Refusing to use an unmarked existing directory');
  await writeFile(marker, JSON.stringify({kind:'studyc-letta-synthetic-spike-v1'}), {flag:'wx',mode:0o600});
}
const require = createRequire(import.meta.url),
  cli = require.resolve("@letta-ai/letta-code");
let key;
try {
  const file = await open(
    args[2],
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    assert(stat.isFile() && stat.size <= 16384 && (stat.mode & 0o077) === 0);
    const config = JSON.parse(await file.readFile("utf8"));
    assert.deepEqual(Object.keys(config), ["DASHSCOPE_API_KEY"]);
    key = config.DASHSCOPE_API_KEY;
    assert(typeof key === "string" && key.length > 16);
  } finally {
    await file.close();
  }
} catch {
  throw Error("Invalid private model configuration");
}
process.chdir(root);
const token = randomUUID(),
  calls = [];
let toolCalls = 0;
const safe = (value) =>
  String(value)
    .replaceAll(key, "[redacted]")
    .replaceAll(token, "[private-token]");
const gateway = http.createServer(async (req, res) => {
  try {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: "qwen3.7-plus-2026-05-26",
              object: "model",
              owned_by: "studyc",
            },
          ],
        }),
      );
      return;
    }
    if (
      req.method !== "POST" ||
      req.url !== "/v1/chat/completions" ||
      req.headers.authorization !== "Bearer " + token
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (calls.length >= 18) {
      res.writeHead(429);
      res.end(JSON.stringify({ error: { message: "spike call limit" } }));
      return;
    }
    let bytes = 0;
    const chunks = [];
    for await (const c of req) {
      bytes += c.length;
      if (bytes > 128 * 1024) throw Error("request too large");
      chunks.push(c);
    }
    const body = JSON.parse(Buffer.concat(chunks));
    const names = (body.tools ?? []).map((t) => t.function?.name);
    assert(names.every((n) => n === "study_material"));
    const record = {
      model: body.model,
      tools: names,
      stream: body.stream,
      usage: null,
    };
    calls.push(record);
    console.log("MODEL_CALL", calls.length, JSON.stringify({ tools: names }));
    const upstream = await fetch(
      "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + key,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          ...body,
          model: "qwen3.7-plus-2026-05-26",
          enable_thinking: false,
          enable_search: false,
          ...(body.stream ? { stream_options: { include_usage: true } } : {}),
          max_tokens: 1024,
        }),
        signal: AbortSignal.timeout(45000),
      },
    );
    res.writeHead(upstream.status, {
      "content-type":
        upstream.headers.get("content-type") ?? "application/json",
    });
    let wire = "";
    for await (const chunk of upstream.body) {
      wire += Buffer.from(chunk).toString("utf8");
      res.write(chunk);
    }
    res.end();
    for (const line of wire.split("\n")) {
      try {
        const item = JSON.parse(
          line.startsWith("data: ") ? line.slice(6) : line,
        );
        if (item.usage)
          record.usage = {
            inputTokens: item.usage.prompt_tokens,
            outputTokens: item.usage.completion_tokens,
            totalTokens: item.usage.total_tokens,
          };
      } catch {}
    }
  } catch (e) {
    console.log("GATEWAY_ERROR", safe(e));
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
});
await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
const port = gateway.address().port;
const children = [];
const sessions = [];
const proxies = [];
const clientDirs = new WeakMap();
const metrics = { coldStartMs: [], turnMs: [], peakRuntimeRssKiB: 0 };
function command(args, env, cwd) {
  return new Promise((ok, fail) => {
    const p = spawn(process.execPath, [cli, ...args], {
      env,
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    p.stdout.on("data", (b) => (output += b));
    p.stderr.on("data", (b) => (output += b));
    p.on("error", fail);
    p.on("exit", (code) =>
      code === 0 ? ok(output) : fail(Error(safe(output.slice(-1800)))),
    );
  });
}
async function runtime(user) {
  const start = Date.now();
  const dir = resolve(root, "state", user);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const env = {
    PATH: process.env.PATH,
    LANG: "en_US.UTF-8",
    LETTA_CONFIG_DIR: dir,
    LETTA_LOCAL_BACKEND_DIR: resolve(dir, "backend"),
    LETTA_CODE_TELEM: "0",
    DO_NOT_TRACK: "1",
    LETTA_LOCAL_BACKEND_EXPERIMENTAL: "1",
  };
  await command(
    [
      "connect",
      "openai-compatible",
      "--base-url",
      `http://127.0.0.1:${port}/v1`,
      "--api-key",
      token,
    ],
    env,
    dir,
  );
  console.log("CONNECTED", user);
  const child = spawn(
    process.execPath,
    [cli, "server", "--backend", "local", "--listen", "ws://127.0.0.1:0"],
    { env, cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);
  const url = await new Promise((ok, fail) => {
    let text = "";
    const timer = setTimeout(
      () => fail(Error("App Server startup deadline")),
      20000,
    );
    function receive(b) {
      text += String(b);
      const match =
        text.match(/WebSocket:\s*(ws:\/\/[^\s]+)/) ||
        text.match(/Listening on\s*(ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        ok(match[1]);
      }
    }
    child.stdout.on("data", receive);
    child.stderr.on("data", receive);
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(Error(safe(text.slice(-1500)) + " exit " + code));
    });
  });
  const client = new LettaAgentClient({
    backend: "remote",
    url,
    requestTimeoutMs: 15000,
  });
  clientDirs.set(client, dir);
  metrics.coldStartMs.push(Date.now() - start);
  return { child, dir, url, client };
}
const tool = {
  name: "study_material",
  label: "读取本轮资料",
  description: "读取本次允许的学习资料，回答资料问题前必须调用。",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  execute: async () => {
    toolCalls++;
    return {
      content: [
        {
          type: "text",
          text: "城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。",
        },
      ],
    };
  },
};
const options = {
  allowedTools: ["study_material"],
  toolset: { base: "none" },
  skillSources: [],
  dreaming: { trigger: "off" },
  permissionMode: "strict",
  canUseTool: async (name) => ({
    behavior: name === "study_material" ? "allow" : "deny",
  }),
  tools: [tool],
};
async function ask(client, agent, question) {
  const start = Date.now();
  const s = client.createSession(agent, {
    ...options,
    cwd: clientDirs.get(client),
  });
  sessions.push(s);
  const otid = randomUUID();
  await s.send(question, { otid });
  const events = [];
  let final;
  for await (const m of s.stream()) {
    events.push(m.type);
    if (m.type === "result") final = m;
    if (m.type === "error") console.log("SDK_ERROR", safe(JSON.stringify(m)));
  }
  console.log(
    "TURN",
    JSON.stringify({
      agent: s.agentId,
      conversation: s.conversationId,
      events,
      success: final?.success,
      result: final?.result,
    }),
  );
  metrics.turnMs.push(Date.now() - start);
  return { session: s, final, otid };
}
const rssTimer = setInterval(() => {
  for (const child of children)
    if (child.exitCode === null) {
      try {
        const rss = Number(
          execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], {
            encoding: "utf8",
          }).trim(),
        );
        metrics.peakRuntimeRssKiB = Math.max(metrics.peakRuntimeRssKiB, rss);
      } catch {}
    }
}, 250);
rssTimer.unref();
try {
  if (args[5] === "--restore-only") {
    const previous = JSON.parse(
      await readFile(resolve(root, "probe-result.json"), "utf8"),
    );
    const rt = await runtime("a");
    const proof = await testRestore(rt, previous.agent);
    previous.restoreProof = proof;
    previous.restoreUsage = calls;
    await writeFile(
      resolve(root, "probe-result.json"),
      JSON.stringify(previous, null, 2),
    );
    console.log("RESTORE_PASS", JSON.stringify(proof));
  } else {
    const a = await runtime("a");
    const agent = await a.client.createAgent({
      cwd: clientDirs.get(a.client),
      model: "openai-compatible/qwen3.7-plus-2026-05-26",
      systemPrompt:
        "你是StudyC学习助手。只使用本次工具返回的资料回答学习问题。资料问题必须先调用study_material工具。学生偏好可从你的常驻记忆读取。不能执行任何其他工具。回答简短。",
      memory: [
        {
          label: "human",
          value: "用户明确确认：每天可学习30分钟，讲解喜欢先举例。",
        },
      ],
      baseTools: [],
      skillSources: [],
      dreaming: { trigger: "off" },
      memfs: true,
    });
    console.log("AGENT_CREATED", agent);
    const first = await ask(
      a.client,
      agent,
      "城市不透水路面对径流有什么影响？请先读取资料。",
    );
    assert(first.final?.success);
    assert(toolCalls > 0);
    assert(first.final.result.includes("径流"));
    const second = await ask(
      a.client,
      agent,
      "我每天可以学习多久？喜欢怎样讲解？",
    );
    assert(second.final?.success);
    assert(second.final.result.includes("30"));
    const b = await runtime("b");
    const bAgent = await b.client.createAgent({
      cwd: b.dir,
      model: "openai-compatible/qwen3.7-plus-2026-05-26",
      systemPrompt: "你是StudyC助手，未知的用户偏好请明确说不知道。",
      baseTools: [],
      skillSources: [],
      dreaming: { trigger: "off" },
      memfs: true,
    });
    const third = await ask(b.client, bAgent, "我每天可以学习多久？");
    assert(third.final?.success);
    assert(!third.final.result.includes("30"));
    const device = await second.session.getDeviceStatus();
    console.log("DEVICE_KEYS", Object.keys(device), device.memoryDirectory);
    for (const current of sessions) current.close();
    await new Promise((done) => {
      if (a.child.exitCode !== null) return done();
      const timer = setTimeout(() => a.child.kill("SIGKILL"), 3000);
      a.child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
      a.child.kill("SIGTERM");
    });
    const resumed = await runtime("a");
    const fourth = await ask(
      resumed.client,
      agent,
      "我每天可学习多久？只回答分钟数。",
    );
    assert(fourth.final?.success);
    assert(fourth.final.result.includes("30"));
    const memoryFiles = await inventory(device.memoryDirectory);
    const beforeMemory = JSON.stringify(memoryFiles);
    await ask(
      resumed.client,
      agent,
      "请把常驻记忆中每日30分钟改成90分钟，不用读取资料。",
    );
    const afterMemory = JSON.stringify(await inventory(device.memoryDirectory));
    assert.equal(afterMemory, beforeMemory);
    const memoryWritesDenied = true;
    const cancellation = await testCancellation(resumed, agent);
    const disconnects = [];
    for (const window of [
      "before_forward",
      "after_forward_without_receipt",
      "after_receipt",
    ])
      disconnects.push(await testDisconnect(resumed, agent, window));
    const cleanAgent = await resumed.client.createAgent({
      cwd: resumed.dir,
      model: "openai-compatible/qwen3.7-plus-2026-05-26",
      systemPrompt: "你是StudyC助手，未知的个人偏好只说不知道。",
      baseTools: [],
      skillSources: [],
      dreaming: { trigger: "off" },
      memfs: true,
    });
    const clean = await ask(resumed.client, cleanAgent, "我每天可学习多久？");
    assert(clean.final?.success);
    assert(!clean.final.result.includes("30"));
    assert(!clean.final.result.includes("90"));
    const restoreProof = await testRestore(resumed, agent);
    const summary = {
      restoreProof,
      memoryWritesDenied,
      cleanAgentRebuild: true,
      memoryFiles,
      cancellation,
      disconnects,
      metrics,
      usage: calls,
      restartPreservedMemory: true,
      sdk: "0.8.90",
      runtime: "0.34.77",
      node: process.version,
      agent,
      conversation: first.session.conversationId,
      model: "qwen3.7-plus-2026-05-26",
      toolCalls,
      calls: calls.length,
      isolatedPreferences: true,
    };
    await writeFile(
      resolve(root, "probe-result.json"),
      JSON.stringify(summary, null, 2),
    );
    console.log("PASS", JSON.stringify(summary));
  }
} catch (e) {
  console.error("PROBE_FAILED", safe(e.stack));
  process.exitCode = 1;
} finally {
  clearInterval(rssTimer);
  for (const proxy of proxies) proxy.close();
  for (const s of sessions) s.close();
  for (const c of children) c.kill("SIGTERM");
  gateway.close();
  setTimeout(() => {
    for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
    process.exit(process.exitCode ?? 0);
  }, 1500).unref();
}

async function testCancellation(rt, agent) {
  const s = rt.client.createSession(agent, { ...options, cwd: rt.dir });
  sessions.push(s);
  await s.ready();
  await s.send("请依据资料写一千字说明城市路面对雨水的影响。", {
    otid: randomUUID(),
  });
  let requested = false,
    final;
  for await (const event of s.stream()) {
    if (event.type === "assistant" && !requested) {
      requested = true;
      await s.abort();
    }
    if (event.type === "result") final = event;
  }
  assert(requested);
  assert(final);
  assert.equal(final.success, false);
  const status = await s.getDeviceStatus({ timeoutMs: 10000 });
  assert.equal(status.isProcessing, false);
  const value = {
    requested,
    terminalObserved: true,
    success: final.success,
    stopReason: final.stopReason,
    errorCode: final.errorCode,
    processing: status.isProcessing,
  };
  console.log("CANCEL", JSON.stringify(value));
  s.close();
  return value;
}

/** Fault injection forwards real SDK frames unchanged; it is not a replacement
 * protocol client. A forwarding trace is test evidence, never assumed by the
 * production executor after a transport timeout. */
async function testDisconnect(rt, agent, window) {
  const sockets = new Set(),
    otid = randomUUID(),
    before = calls.length;
  let armed = false,
    cut = false,
    receipt = null;
  const proxy = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    maxPayload: 512 * 1024,
  });
  proxies.push(proxy);
  await new Promise((done) => proxy.once("listening", done));
  const cutBoth = (a, b) => {
    if (cut) return;
    cut = true;
    a.terminate();
    b.terminate();
  };
  proxy.on("connection", (down) => {
    const up = new WebSocket(rt.url);
    sockets.add(down);
    sockets.add(up);
    const queue = [];
    up.on("open", () => {
      for (const data of queue) up.send(data, { binary: false });
    });
    down.on("message", (data) => {
      const v = JSON.parse(String(data));
      if (v.type === "input" && v.payload?.kind === "create_message") {
        armed = true;
        if (window === "before_forward") {
          cutBoth(down, up);
          return;
        }
      }
      if (up.readyState === WebSocket.OPEN) up.send(data, { binary: false });
      else queue.push(data);
    });
    up.on("message", (data) => {
      if (armed && !cut) {
        if (window === "after_forward_without_receipt") {
          cutBoth(down, up);
          return;
        }
        const v = JSON.parse(String(data));
        if (window === "after_receipt" && String(data).includes(otid)) {
          receipt = v.type;
          if (down.readyState === WebSocket.OPEN)
            down.send(data, { binary: false });
          setTimeout(() => cutBoth(down, up), 0);
          return;
        }
      }
      if (down.readyState === WebSocket.OPEN)
        down.send(data, { binary: false });
    });
    down.on("close", () => {
      sockets.delete(down);
      if (up.readyState === WebSocket.OPEN) up.close();
    });
    up.on("close", () => {
      sockets.delete(up);
      if (down.readyState === WebSocket.OPEN) down.close();
    });
    up.on("error", () => {
      if (down.readyState === WebSocket.OPEN) down.close();
    });
    down.on("error", () => {
      if (up.readyState === WebSocket.OPEN) up.close();
    });
  });
  const client = new LettaAgentClient({
    backend: "remote",
    url: `ws://127.0.0.1:${proxy.address().port}/ws`,
    requestTimeoutMs: 5000,
  });
  const s = client.createSession(agent, { ...options, cwd: rt.dir });
  sessions.push(s);
  const ready = await s.ready();
  await s.send("我每天可学习多久？请只答分钟数。", { otid }).catch(() => {});
  const deadline = Date.now() + 10000;
  while (!cut && Date.now() < deadline)
    await new Promise((done) => setTimeout(done, 20));
  if (!cut) {
    for (const ws of sockets) ws.terminate();
    throw Error("Fault window was not reached: " + window);
  }
  s.close();
  for (const ws of sockets) ws.terminate();
  proxy.close();
  const resumed = rt.client.resumeSession(ready.conversationId, {
    ...options,
    cwd: rt.dir,
  });
  sessions.push(resumed);
  await resumed.ready();
  const bootstrap = await resumed.bootstrapState({ limit: 50, order: "asc" }),
    status = await resumed.getDeviceStatus({ timeoutMs: 10000 });
  const messages = await resumed.listMessages({
    conversationId: ready.conversationId,
    limit: 50,
    order: "asc",
  });
  const found = messages.messages.some((m) => JSON.stringify(m).includes(otid));
  // A missing message on a possibly queued/active backend is not proof of absence.
  const state =
    window === "before_forward"
      ? "proven_not_forwarded"
      : found
        ? "accepted_message_found"
        : "unknown_requires_reconciliation";
  const value = {
    window,
    canonicalAgent: bootstrap.agentId,
    canonicalConversation: bootstrap.conversationId,
    receipt,
    otidFound: found,
    processing: status.isProcessing,
    state,
    additionalModelCalls: calls.length - before,
    toolsReregistered: bootstrap.tools ?? null,
  };
  if (window === "before_forward") assert.equal(calls.length, before);
  if (window === "after_receipt") {
    resumed.close();
    const beforeTools = toolCalls;
    const next = await ask(
      rt.client,
      agent,
      "城市不透水路面对径流有什么影响？请先读取资料。",
    );
    assert(next.final?.success);
    assert(toolCalls > beforeTools);
    assert(next.final.result.includes("径流"));
    value.toolCallbackAfterReconnect = true;
    value.cleanConversationUsed = true;
  }
  console.log("DISCONNECT", JSON.stringify(value));
  resumed.close();
  return value;
}

async function inventory(dir, prefix = "") {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const name = prefix + entry.name,
      path = resolve(dir, entry.name);
    if (entry.isDirectory())
      result.push(...(await inventory(path, name + "/")));
    else if (entry.isFile()) {
      const bytes = await readFile(path);
      result.push({
        name,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

async function testRestore(rt, agent) {
  for (const s of sessions) s.close();
  await new Promise((done) => {
    if (rt.child.exitCode !== null) return done();
    const timer = setTimeout(() => rt.child.kill("SIGKILL"), 3000);
    rt.child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    rt.child.kill("SIGTERM");
  });
  const suffix = randomUUID(),
    backup = resolve(root, "backups", "a-" + suffix);
  await mkdir(resolve(root, "backups"), { recursive: true, mode: 0o700 });
  await cp(rt.dir, backup, { recursive: true });
  await rename(rt.dir, rt.dir + "-pre-restore-" + suffix);
  await cp(backup, rt.dir, { recursive: true });
  const restored = await runtime("a"),
    answer = await ask(
      restored.client,
      agent,
      "我每天可学习多久？只答分钟数。",
    );
  assert(answer.final?.success);
  assert(answer.final.result.includes("30"));
  const status = await answer.session.getDeviceStatus();
  assert(status.memoryDirectory.startsWith(restored.dir + "/"));
  return {
    sameCanonicalAgent: true,
    fullStateBackupRestored: true,
    privateRootRelativeMemory: status.memoryDirectory.slice(
      restored.dir.length + 1,
    ),
    note: "Restored to the same runtime path; relocation is not assumed safe.",
  };
}
