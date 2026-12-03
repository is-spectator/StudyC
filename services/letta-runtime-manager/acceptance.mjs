/** Real local Docker + SDK acceptance, no production users and no model key. */
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  writeFile,
  readFile,
  truncate,
  unlink,
  open,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { RuntimeManager } from "./manager.mjs";
import { createManagerServer } from "./main.mjs";
import { RuntimeManagerClient } from "../../server/dist/letta/runtime-manager-client.js";
import { createPassageGrounding } from "../../server/dist/generation/passage-grounding.js";
import { learningSchema } from "../../server/dist/generation/learning-output.js";
import { validateGenerationOutput } from "../../server/dist/generation/provider.js";
import { constants } from "node:fs";
const require = createRequire(
    fileURLToPath(
      new URL("../../tools/letta-spike/package.json", import.meta.url),
    ),
  ),
  WS = require("ws");
const { LettaAgentClient } = await import(
  new URL(
    "../../tools/letta-spike/node_modules/@letta-ai/letta-agent-sdk/dist/index.js",
    import.meta.url,
  )
);
const run = promisify(execFile);
process.umask(0o077);
let modelKey, expectedStructuredSchema;
const modelCalls = [];
if (process.argv[3] !== undefined) {
  assert.equal(process.argv[3], "--bailian-secrets");
  const file = await open(
    process.argv[4],
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    assert(stat.isFile() && stat.size < 16384 && (stat.mode & 0o077) === 0);
    const secret = JSON.parse(await file.readFile("utf8"));
    assert.deepEqual(Object.keys(secret), ["DASHSCOPE_API_KEY"]);
    modelKey = secret.DASHSCOPE_API_KEY;
  } finally {
    await file.close();
  }
}
const image = process.argv[2];
assert(/^sha256:[a-f0-9]{64}$/.test(image ?? ""));
const root = resolve(".local", "letta-runtime-qa-" + randomUUID());
await mkdir(root, { recursive: true, mode: 0o700 });
const descriptors = ["a", "b", "oom"].map(() => ({
  id: randomUUID(),
  user_id: randomUUID(),
  epoch: 1,
  runtime_key: randomUUID(),
}));
const gateway = http.createServer(async (req, res) => {
  try {
    let authenticated = false;
    for (const d of descriptors) {
      try {
        if (
          req.headers.authorization ===
          "Bearer " +
            (
              await readFile(
                join(root, "runtimes", d.runtime_key, ".inference-token"),
                "utf8",
              )
            ).trim()
        )
          authenticated = true;
      } catch {}
    }
    if (!authenticated) {
      res.writeHead(403);
      res.end();
      return;
    }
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
      modelKey &&
      req.method === "POST" &&
      req.url === "/v1/chat/completions"
    ) {
      if (modelCalls.length >= 6) {
        res.writeHead(429);
        res.end();
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const c of req) {
        bytes += c.length;
        if (bytes > 128 * 1024) throw Error();
        chunks.push(c);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      report.gatewayToolNames ??= [];
      report.gatewayToolNames.push(
        (body.tools ?? []).map((t) => t.function?.name),
      );
      assert(
        (body.tools ?? []).every(
          (t) =>
            t.function?.name === "study_material" ||
            (t.function?.name === "StructuredOutput" &&
              expectedStructuredSchema &&
              JSON.stringify(t.function.parameters) ===
                JSON.stringify(expectedStructuredSchema)),
        ),
      );
      const receipt = { usage: null };
      modelCalls.push(receipt);
      const upstream = await fetch(
        "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + modelKey,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            ...body,
            model: "qwen3.7-plus-2026-05-26",
            enable_thinking: false,
            enable_search: false,
            max_tokens: 1024,
            ...(body.stream ? { stream_options: { include_usage: true } } : {}),
          }),
          signal: AbortSignal.timeout(45000),
        },
      );
      receipt.upstreamStatus = upstream.status;
      if (!upstream.ok) {
        res.writeHead(upstream.status);
        res.end(JSON.stringify({ error: { message: "probe_upstream_error" } }));
        return;
      }
      res.writeHead(200, {
        "content-type":
          upstream.headers.get("content-type") ?? "application/json",
      });
      let wire = "";
      for await (const c of upstream.body) {
        wire += Buffer.from(c).toString("utf8");
        res.write(c);
      }
      res.end();
      for (const line of wire.split(String.fromCharCode(10))) {
        try {
          const item = JSON.parse(
            line.startsWith("data: ") ? line.slice(6) : line,
          );
          if (item.usage)
            receipt.usage = {
              inputTokens: item.usage.prompt_tokens,
              outputTokens: item.usage.completion_tokens,
              totalTokens: item.usage.total_tokens,
            };
        } catch {}
      }
      return;
    }
    res.writeHead(503, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        error: {
          message: "Model requests disabled for runtime-isolation acceptance",
        },
      }),
    );
  } catch {
    res.writeHead(503);
    res.end();
  }
});
await new Promise((done, reject) => {
  gateway.once("error", reject);
  gateway.listen(18984, "127.0.0.1", done);
});
const trap = http.createServer((req, res) => res.end("HOST_PORT_CANARY"));
await new Promise((done, reject) => {
  trap.once("error", reject);
  trap.listen(18985, "127.0.0.1", done);
});
const manager = new RuntimeManager({
  stateRoot: root,
  image,
  inferencePort: 18984,
  uid: process.getuid(),
  gid: process.getgid(),
  startupMs: 30_000,
});
let control;
const sessions = [];
const report = { schemaVersion: 1, passed: false, root, image, tests: [] };
async function command(args) {
  try {
    return (
      await run("docker", args, {
        encoding: "utf8",
        timeout: 20000,
        maxBuffer: 32768,
      })
    ).stdout.trim();
  } catch {
    throw Error("docker_acceptance_command_failed");
  }
}
const options = {
  cwd: "/state/workspace",
  allowedTools: [],
  toolset: { base: "none" },
  skillSources: [],
  dreaming: { trigger: "off" },
  permissionMode: "strict",
  canUseTool: async () => ({
    behavior: "deny",
    message: "Not allowed in StudyC",
  }),
};
class TraceSocket extends WS {
  constructor(url, options) {
    super(url, options);
    this.on("close", (code, reason) => {
      report.socketClosures ??= [];
      report.socketClosures.push({
        code,
        reason: String(reason).slice(0, 500),
      });
    });
  }
}
const sdk = (c) =>
  new LettaAgentClient({
    backend: "remote",
    url: c.url,
    authToken: c.authToken,
    WebSocket: TraceSocket,
    requestTimeoutMs: 10000,
  });
try {
  const start = Date.now();
  await manager.initialise();
  control = await createManagerServer(manager, randomBytes(32), { port: 0 });
  // Use a shared private key for the actual API/manager integration path.
  await new Promise((done) => control.close(done));
  const key = randomBytes(32);
  control = await createManagerServer(manager, key, { port: 0 });
  const base = `http://127.0.0.1:${control.address().port}`,
    client = new RuntimeManagerClient(base, key);
  assert.equal(
    (
      await fetch(base + "/internal/runtimes/ensure", {
        method: "POST",
        body: "{}",
      })
    ).status,
    403,
  );
  const startupA = Date.now();
  const [a, a2] = await Promise.all([
    client.ensure(descriptors[0]),
    client.ensure({ ...descriptors[0] }),
  ]);
  assert.equal(a.url, a2.url);
  report.startupAMs = Date.now() - startupA;
  report.tests.push("concurrent_initialisation_deduplicated");
  const startupB = Date.now();
  const b = await client.ensure(descriptors[1]);
  report.startupBMs = Date.now() - startupB;
  const infoA = await manager.inspect(manager.name(descriptors[0])),
    infoB = await manager.inspect(manager.name(descriptors[1]));
  for (const [info, d] of [
    [infoA, descriptors[0]],
    [infoB, descriptors[1]],
  ]) {
    assert.equal(info.HostConfig.ReadonlyRootfs, true);
    assert.equal(info.HostConfig.Memory, 768 * 1024 * 1024);
    assert.equal(info.HostConfig.PidsLimit, 96);
    assert.equal(info.HostConfig.NanoCpus, 750000000);
    assert.equal(info.Mounts.length, 1);
    assert.equal(info.Mounts[0].Destination, "/state");
    assert.equal(info.Mounts[0].Type, "volume");
    assert.equal(info.Mounts[0].Name, manager.volumeName(d));
    assert.equal(info.NetworkSettings.Ports["4500/tcp"][0].HostIp, "127.0.0.1");
  }
  assert.notEqual(infoA.Mounts[0].Source, infoB.Mounts[0].Source);
  report.tests.push("separate_state_mounts_and_bounded_resources");
  const unauthorised = await fetch(
    a.url.replace("ws:", "http:").replace("/ws", "/app-server-info"),
  );
  assert.equal(unauthorised.status, 401);
  report.tests.push("app_server_requires_capability");
  console.log(JSON.stringify({ step: "containers_ready" }));
  const ca = sdk(a),
    agent = await ca.createAgent({
      cwd: "/state/workspace",
      model: "openai-compatible/qwen3.7-plus-2026-05-26",
      systemPrompt: "StudyC isolated tutor.",
      memory: [
        { label: "human", value: "用户明确确认每天30分钟，喜欢先举例。" },
      ],
      baseTools: [],
      skillSources: [],
      dreaming: { trigger: "off" },
      memfs: true,
    });
  console.log(JSON.stringify({ step: "agent_created" }));
  const sa = ca.createSession(agent, options);
  sessions.push(sa);
  const ready = await sa.ready(),
    status = await sa.getDeviceStatus();
  assert(status.memoryDirectory.startsWith("/state/"));
  assert.equal(status.permissionMode, "strict");
  await volumeOperation(
    descriptors[1],
    "import fs from 'node:fs/promises';await fs.writeFile('/state/b-canary','B_PRIVATE_FIXTURE')",
    true,
  );
  assert.equal(
    await volumeOperation(
      descriptors[1],
      "import fs from 'node:fs/promises';process.stdout.write(await fs.readFile('/state/b-canary','utf8'))",
    ),
    "B_PRIVATE_FIXTURE",
  );
  if (modelKey) {
    report.structured = await testStructured(ca, agent);
    const cb = sdk(b),
      bAgent = await cb.createAgent({
        cwd: "/state/workspace",
        model: "openai-compatible/qwen3.7-plus-2026-05-26",
        systemPrompt:
          "你是StudyC助手。只回答你已经知道的用户偏好，未知的个人信息明确说不知道。",
        baseTools: [],
        skillSources: [],
        dreaming: { trigger: "off" },
        memfs: true,
      });
    const sb = cb.createSession(bAgent, options);
    sessions.push(sb);
    await sb.send("我每天可以学习多久？");
    let final;
    for await (const m of sb.stream()) if (m.type === "result") final = m;
    assert(final?.success);
    assert(!final.result.includes("30"));
    report.tests.push(
      "live_bailian_strict_json_original_citations_and_two_user_memory_isolation",
    );
  }
  const otherIp = Object.values(infoB.NetworkSettings.Networks)[0].IPAddress;
  report.peakMemoryBytes = Number(
    await command([
      "exec",
      "--user",
      String(process.getuid()),
      manager.name(descriptors[0]),
      "node",
      "--input-type=module",
      "-e",
      "import fs from 'node:fs/promises';process.stdout.write(await fs.readFile('/sys/fs/cgroup/memory.peak','utf8'))",
    ]),
  );
  const networkScript = `import assert from 'node:assert/strict';import fs from 'node:fs/promises';const status=await fs.readFile('/proc/1/status','utf8');assert(/^CapBnd:\\s+0+$/m.test(status));assert(/^CapEff:\\s+0+$/m.test(status));assert(/^NoNewPrivs:\\s+1$/m.test(status));for(const path of ['/var/run/docker.sock','/state/b-canary','/host-secrets/clyna.json'])await assert.rejects(fs.readFile(path));for(const url of ['http://host.docker.internal:18985','https://1.1.1.1','http://${otherIp}:4500/app-server-info'])await assert.rejects(fetch(url,{signal:AbortSignal.timeout(1000)}));console.log('caps_fs_network_pass')`;
  assert.equal(
    await command([
      "exec",
      "--user",
      String(process.getuid()),
      manager.name(descriptors[0]),
      "node",
      "--input-type=module",
      "-e",
      networkScript,
    ]),
    "caps_fs_network_pass",
  );
  report.tests.push(
    "no_capabilities_host_credentials_cross_user_or_arbitrary_egress",
  );
  sa.close();
  await client.stop(descriptors[0]);
  assert.equal(
    (await manager.inspect(manager.name(descriptors[0])))?.State?.Running ??
      false,
    false,
  );
  const resumed = await client.ensure(descriptors[0]),
    resumedSdk = sdk(resumed),
    resume = resumedSdk.resumeSession(ready.conversationId, options);
  sessions.push(resume);
  const restored = await resume.ready();
  assert.equal(restored.agentId, agent);
  assert.equal(restored.conversationId, ready.conversationId);
  const memory = await volumeOperation(
    descriptors[0],
    `import fs from 'node:fs/promises';process.stdout.write(await fs.readFile('/state/backend/memfs/${agent}/memory/human.md','utf8'))`,
  );
  assert(memory.includes("30"));
  report.tests.push(
    "idle_stop_restart_preserves_canonical_agent_conversation_and_memory",
  );
  await assert.rejects(
    client.ensure({ ...descriptors[0], user_id: randomUUID() }),
    (e) => e.code === "runtime_owner_mismatch",
  );
  report.tests.push("forged_owner_rejected");
  await client.stop(descriptors[1]);
  const oldLimit = manager.config.memoryMiB;
  manager.config.memoryMiB = 32;
  let oomCode;
  try {
    await client.ensure(descriptors[2]);
    throw Error("Unexpected ready under 32MiB limit");
  } catch (e) {
    oomCode = e.code;
    assert(
      ["runtime_oom", "runtime_start_failed", "runtime_start_timeout"].includes(
        oomCode,
      ),
    );
  } finally {
    manager.config.memoryMiB = oldLimit;
  }
  assert.equal(await manager.inspect(manager.name(descriptors[2])), null);
  report.oomCode = oomCode;
  report.tests.push("memory_failure_is_bounded_and_leaves_no_container");
  await volumeOperation(
    descriptors[0],
    "import fs from 'node:fs/promises';await fs.writeFile('/state/quota-probe.bin','');await fs.truncate('/state/quota-probe.bin',65*1024*1024)",
    true,
  );
  await manager.sweep();
  for (let i = 0; i < 50; i++) {
    if (!(await manager.inspect(manager.name(descriptors[0])))?.State?.Running)
      break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(
    (await manager.inspect(manager.name(descriptors[0])))?.State?.Running ??
      false,
    false,
  );
  await assert.rejects(
    client.ensure(descriptors[0]),
    (e) => e.code === "runtime_disk_limit",
  );
  await volumeOperation(
    descriptors[0],
    "import fs from 'node:fs/promises';await fs.unlink('/state/quota-probe.bin')",
    true,
  );
  report.tests.push("disk_soft_limit_stops_runtime_and_refuses_restart");
  report.modelCalls = modelCalls;
  await client.ensure(descriptors[0]);
  report.coldBoots = [];
  for (let i = 0; i < 5; i++) {
    const d = {
      id: randomUUID(),
      user_id: randomUUID(),
      epoch: 1,
      runtime_key: randomUUID(),
    };
    descriptors.push(d);
    const started = Date.now();
    const connection = await client.ensure(d),
      c = sdk(connection),
      a = await c.createAgent({
        cwd: "/state/workspace",
        model: "openai-compatible/qwen3.7-plus-2026-05-26",
        systemPrompt: "StudyC cold-start fixture.",
        baseTools: [],
        skillSources: [],
        dreaming: { trigger: "off" },
        memfs: true,
      });
    const session = c.createSession(a, options);
    sessions.push(session);
    const canonical = await session.ready();
    assert.equal(canonical.agentId, a);
    session.close();
    await client.stop(d);
    report.coldBoots.push({
      index: i + 1,
      passed: true,
      elapsedMs: Date.now() - started,
    });
    console.log(JSON.stringify({ step: "cold_boot_pass", index: i + 1 }));
  }
  report.tests.push(
    "five_fresh_native_volume_cold_starts_without_file_lock_errors",
  );
  const otherManager = new RuntimeManager(manager.config);
  await assert.rejects(
    otherManager.initialise(),
    (e) => e.code === "manager_already_running",
  );
  await manager.close();
  assert.equal(await manager.inspect(manager.name(descriptors[0])), null);
  report.tests.push("singleton_manager_shutdown_stops_owned_containers");
  report.elapsedMs = Date.now() - start;
  report.passed = true;
  console.log(
    JSON.stringify({
      passed: true,
      tests: report.tests,
      oomCode: report.oomCode,
      elapsedMs: report.elapsedMs,
    }),
  );
} catch (e) {
  report.modelCalls = modelCalls;
  report.failure = String(e);
  report.failureState = [];
  for (const d of descriptors) {
    const info = await manager.inspect(manager.name(d));
    if (info) {
      let privateLog = await volumeOperation(
        d,
        "import fs from 'node:fs/promises';process.stdout.write(await fs.readFile('/state/runtime-private.log','utf8').catch(()=>''))",
      ).catch(() => "");
      for (const file of [".control-token", ".inference-token"]) {
        const token = await readFile(
          join(manager.directory(d), file),
          "utf8",
        ).catch(() => "");
        if (token) privateLog = privateLog.replaceAll(token, "[redacted]");
      }
      report.failureState.push({
        privateLog: privateLog.slice(-6000),
        key: d.runtime_key,
        state: info.State,
        logs: await command(["logs", "--tail", "20", manager.name(d)]).catch(
          () => null,
        ),
      });
    }
  }
  console.error(
    JSON.stringify({
      passed: false,
      failure: report.failure,
      containers: report.failureState,
      socketClosures: report.socketClosures,
    }),
  );
  process.exitCode = 1;
} finally {
  for (const s of sessions) s.close();
  for (const d of descriptors)
    await manager.stop(d, "acceptance_cleanup").catch(() => {});
  if (control) await new Promise((done) => control.close(done));
  await manager.close();
  await new Promise((done) => gateway.close(done));
  await new Promise((done) => trap.close(done));
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2), {
    mode: 0o600,
  });
  await writeFile(
    resolve(".local/letta-spike/runtime-acceptance.json"),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
}

async function testStructured(client, agent) {
  const body = "城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。";
  const snapshot = {
    schemaVersion: 1,
    promptVersion: "chat-answer-v1",
    config: {
      language: "zh-CN",
      question: "城市不透水路面对下渗和径流有什么影响？",
      history: [],
    },
    sources: [
      {
        sourceId: "s1",
        materialId: randomUUID(),
        version: 1,
        title: "水循环资料",
        body,
        bodySha256: createHash("sha256").update(body).digest("hex"),
        sourceFileId: null,
        pages: [],
        pageProvenance: "plain_text",
      },
    ],
  };
  const grounding = createPassageGrounding(snapshot, learningSchema(snapshot));
  expectedStructuredSchema = grounding.schema;
  let callbacks = 0;
  const s = client.createSession(agent, {
    ...options,
    allowedTools: ["study_material"],
    canUseTool: async (name) => ({
      behavior: name === "study_material" ? "allow" : "deny",
    }),
    outputFormat: {
      type: "json_schema",
      schema: grounding.schema,
      maxRetries: 0,
    },
    tools: [
      {
        name: "study_material",
        label: "本轮资料",
        description: "读取当前允许的资料，回答资料问题前必须先调用。",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execute: async () => {
          callbacks++;
          return {
            content: [
              { type: "text", text: JSON.stringify(grounding.sources) },
            ],
          };
        },
      },
    ],
  });
  sessions.push(s);
  await s.send(
    "先调用study_material读取资料，再回答：城市不透水路面对下渗和径流有什么影响？仅依据资料，引用提供的evidenceId。",
  );
  let result;
  for await (const event of s.stream())
    if (event.type === "result") result = event;
  if (!result?.success)
    report.structuredFailure = {
      code: result?.errorCode,
      reason: result?.stopReason,
      detail: result?.errorDetail ?? result?.error,
    };
  assert(result?.success, JSON.stringify(report.structuredFailure));
  assert(callbacks > 0);
  assert.equal(result.recoveryAttempts ?? 0, 0);
  const payload = result.structuredOutput ?? JSON.parse(result.result),
    validated = validateGenerationOutput(
      grounding.resolve(JSON.stringify(payload)),
      snapshot,
    );
  assert("answer" in validated);
  assert(!validated.insufficientEvidence);
  assert(validated.citations.length > 0);
  for (const c of validated.citations) {
    assert.equal(body.slice(c.start, c.end), c.quote);
    assert.equal(c.materialId, snapshot.sources[0].materialId);
  }
  return {
    toolCallbacks: callbacks,
    success: true,
    recoveryAttempts: result.recoveryAttempts ?? 0,
    answer: validated.answer,
    citations: validated.citations,
  };
}

async function volumeOperation(d, code, write = false) {
  const running = (await manager.inspect(manager.name(d)))?.State?.Running;
  const args = running
    ? [
        "exec",
        "--user",
        String(process.getuid()),
        manager.name(d),
        "node",
        "--input-type=module",
        "-e",
        code,
      ]
    : [
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--security-opt",
        "no-new-privileges",
        "--cap-drop",
        "ALL",
        "--memory",
        "64m",
        "--pids-limit",
        "32",
        "--user",
        process.getuid() + ":" + process.getgid(),
        "--mount",
        `type=volume,src=${manager.volumeName(d)},dst=/state${write ? "" : ",readonly"}`,
        "--entrypoint",
        "node",
        image,
        "--input-type=module",
        "-e",
        code,
      ];
  return command(args);
}
