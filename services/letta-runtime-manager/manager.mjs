import { constants } from "node:fs";
import { validateProjection, projectionWriter } from "./projection.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  readFile,
  writeFile,
  lstat,
  readdir,
  open,
  unlink,
} from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";
const execute = promisify(execFile),
  uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export class RuntimeError extends Error {
  constructor(code = "runtime_unavailable") {
    super(code);
    this.code = code;
  }
}
// Missing objects are the only inspect failures that prove absence. A stopped
// daemon, timeout or permission error must never be acknowledged as a stop.
export function containerFailure(args, error) {
  if (
    args[0] === "inspect" &&
    error?.code === 1 &&
    /^Error(?: response from daemon)?: No such (?:object|image|container|network|volume): [^\r\n]+\s*$/.test(
      String(error.stderr ?? "").trim(),
    )
  )
    return new RuntimeError("container_object_missing");
  return new RuntimeError("container_command_failed");
}
export function descriptor(raw) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).sort().join(",") !== "epoch,id,runtime_key,user_id" ||
    !["id", "runtime_key", "user_id"].every(
      (k) => typeof raw[k] === "string" && uuid.test(raw[k]),
    ) ||
    !Number.isSafeInteger(raw.epoch) ||
    raw.epoch < 1 ||
    raw.epoch > 2147483647
  )
    throw new RuntimeError("invalid_descriptor");
  return {
    id: raw.id,
    user_id: raw.user_id,
    epoch: raw.epoch,
    runtime_key: raw.runtime_key,
  };
}
export class RuntimeManager {
  constructor(config) {
    if (
      !isAbsolute(config.stateRoot) ||
      !/^sha256:[a-f0-9]{64}$/.test(config.image) ||
      !Number.isInteger(config.inferencePort) ||
      config.inferencePort < 1024 ||
      config.inferencePort > 65535 ||
      !Number.isInteger(config.uid) ||
      config.uid < 1 ||
      !Number.isInteger(config.gid) ||
      config.gid < 1
    )
      throw new RuntimeError("invalid_configuration");
    if (
      config.namespace !== undefined &&
      !/^restore-[a-f0-9]{8,16}$/.test(config.namespace)
    )
      throw new RuntimeError("invalid_configuration");
    this.config = {
      memoryMiB: 768,
      cpus: 0.75,
      pids: 96,
      diskBytes: 64 * 1024 * 1024,
      startupMs: 30_000,
      idleMs: 300_000,
      maxRunning: 2,
      ...config,
    };
    this.pending = new Map();
    this.access = new Map();
    this.closed = false;
    this.capacityChain = Promise.resolve();
    for (const [name, min, max] of [
      ["memoryMiB", 32, 1024],
      ["cpus", 0.1, 2],
      ["pids", 32, 256],
      ["diskBytes", 1048576, 268435456],
      ["startupMs", 1000, 60000],
      ["idleMs", 1000, 600000],
      ["maxRunning", 1, 4],
    ]) {
      const value = this.config[name];
      if (
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (name !== "cpus" && !Number.isInteger(value))
      )
        throw new RuntimeError("invalid_configuration");
    }
  }
  async docker(args, timeout = 15000) {
    try {
      return (
        await execute("docker", args, {
          timeout,
          maxBuffer: 1024 * 1024,
          encoding: "utf8",
        })
      ).stdout.trim();
    } catch (error) {
      throw containerFailure(args, error);
    }
  }
  async inspect(name) {
    try {
      return JSON.parse(await this.docker(["inspect", name]))[0];
    } catch (error) {
      if (error.code === "container_object_missing") return null;
      throw error;
    }
  }
  name(d) {
    return (
      "studyc-letta-" +
      (this.config.namespace ? this.config.namespace + "-" : "") +
      d.runtime_key
    );
  }
  directory(d) {
    return join(this.config.stateRoot, "runtimes", d.runtime_key);
  }
  async initialise() {
    await mkdir(this.config.stateRoot, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.config.stateRoot);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0
    )
      throw new RuntimeError("private_state_required");
    await this.acquireLock();
    try {
      await mkdir(join(this.config.stateRoot, "runtimes"), {
        recursive: true,
        mode: 0o700,
      });
      const layout = join(this.config.stateRoot, "state-layout.json");
      try {
        const saved = JSON.parse(await readFile(layout, "utf8"));
        if (saved.kind !== "studyc-native-volumes-v1")
          throw new RuntimeError("runtime_layout_mismatch");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        const entries = await readdir(this.config.stateRoot);
        if (
          entries.some(
            (name) => !["manager.lock", "runtimes"].includes(name),
          ) ||
          (await readdir(join(this.config.stateRoot, "runtimes"))).length
        )
          throw new RuntimeError("runtime_state_requires_migration");
        await writeFile(
          layout,
          JSON.stringify({ kind: "studyc-native-volumes-v1" }),
          { flag: "wx", mode: 0o600 },
        );
      }
      const image = await this.inspect(this.config.image),
        labels = image?.Config?.Labels ?? {};
      if (
        image?.Id !== this.config.image ||
        labels["ai.clyna.studyc.runtime"] !== "1" ||
        labels["ai.clyna.studyc.sdk"] !== "0.8.90" ||
        labels["ai.clyna.studyc.app"] !== "0.34.77" ||
        labels["ai.clyna.studyc.node"] !== "24.22.1"
      )
        throw new RuntimeError("runtime_version_mismatch");
      await this.sweep();
      this.timer = setInterval(() => void this.sweep().catch(() => {}), 1000);
      this.timer.unref();
    } catch (error) {
      await this.releaseLock();
      throw error;
    }
  }
  serial(d, fn) {
    const key = d.runtime_key,
      previous = this.pending.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    this.pending.set(key, next);
    next
      .finally(() => {
        if (this.pending.get(key) === next) this.pending.delete(key);
      })
      .catch(() => {});
    return next;
  }
  async verifyState(d) {
    const dir = this.directory(d);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(dir);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0
    )
      throw new RuntimeError("private_state_required");
    if ((await readdir(dir)).includes("retired.json"))
      throw new RuntimeError("runtime_retired");
    const marker = join(dir, "runtime.json");
    let old;
    try {
      old = JSON.parse(await readFile(marker, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw new RuntimeError("runtime_state_invalid");
    }
    if (old) {
      if (JSON.stringify(old) !== JSON.stringify(d))
        throw new RuntimeError("runtime_owner_mismatch");
    } else {
      if ((await readdir(dir)).length)
        throw new RuntimeError("unrecognised_runtime_state");
      await writeFile(marker, JSON.stringify(d), { flag: "wx", mode: 0o600 });
    }
    for (const file of [".control-token", ".inference-token"]) {
      try {
        const s = await lstat(join(dir, file));
        if (
          !s.isFile() ||
          s.isSymbolicLink() ||
          (s.mode & 0o077) !== 0 ||
          !/^[A-Za-z0-9_-]{43}$/.test(
            (await readFile(join(dir, file), "utf8")).trim(),
          )
        )
          throw new RuntimeError("private_runtime_token_required");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
        await writeFile(
          join(dir, file),
          randomBytes(32).toString("base64url"),
          { flag: "wx", mode: 0o600 },
        );
      }
    }
    await this.prepareVolume(d, dir);
    if ((await this.volumeUsage(d)) > this.config.diskBytes)
      throw new RuntimeError("runtime_disk_limit");
    return dir;
  }
  volumeName(d) {
    return (
      "studyc-letta-state-" +
      (this.config.namespace ? this.config.namespace + "-" : "") +
      d.runtime_key
    );
  }
  async prepareVolume(d, dir) {
    const name = this.volumeName(d);
    let volume = await this.inspect(name);
    if (!volume) {
      await this.docker([
        "volume",
        "create",
        "--label",
        "ai.clyna.studyc.managed=1",
        ...(this.config.namespace
          ? ["--label", "ai.clyna.studyc.namespace=" + this.config.namespace]
          : []),
        "--label",
        "ai.clyna.studyc.runtime_key=" + d.runtime_key,
        "--label",
        "ai.clyna.studyc.user_id=" + d.user_id,
        "--label",
        "ai.clyna.studyc.epoch=" + d.epoch,
        name,
      ]);
      volume = await this.inspect(name);
    }
    const labels = volume?.Labels ?? {};
    if (
      volume?.Driver !== "local" ||
      (volume.Options && Object.keys(volume.Options).length)
    )
      throw new RuntimeError("volume_driver_invalid");
    if (
      (labels["ai.clyna.studyc.namespace"] ?? "") !==
        (this.config.namespace ?? "") ||
      labels["ai.clyna.studyc.runtime_key"] !== d.runtime_key ||
      labels["ai.clyna.studyc.user_id"] !== d.user_id ||
      labels["ai.clyna.studyc.epoch"] !== String(d.epoch)
    )
      throw new RuntimeError("volume_owner_mismatch");
    const code = `import fs from 'node:fs/promises';import assert from 'node:assert/strict';const [uid,gid]=process.argv.slice(1).map(Number);const files=['.control-token','.inference-token'];const expected=await fs.readFile('/seed/runtime.json','utf8');let marker;try{marker=await fs.readFile('/state/runtime.json','utf8')}catch(e){if(e.code!=='ENOENT')throw e}if(marker!==undefined){assert.equal(marker,expected);for(const file of files)assert.equal(await fs.readFile('/state/'+file,'utf8'),await fs.readFile('/seed/'+file,'utf8'));const stat=await fs.stat('/state');assert.equal(stat.uid,uid);assert.equal(stat.mode&511,448)}else{const existing=await fs.readdir('/state');assert(existing.every(name=>files.includes(name)));for(const file of files){await fs.copyFile('/seed/'+file,'/state/'+file);await fs.chmod('/state/'+file,384);await fs.chown('/state/'+file,uid,gid)}await fs.copyFile('/seed/runtime.json','/state/runtime.json');await fs.chmod('/state/runtime.json',384);await fs.chown('/state/runtime.json',uid,gid);await fs.chown('/state',uid,gid);await fs.chmod('/state',448)}`;
    try {
      await this.docker(
        [
          "run",
          "--rm",
          "--network",
          "none",
          "--read-only",
          "--security-opt",
          "no-new-privileges",
          "--cap-drop",
          "ALL",
          "--cap-add",
          "CHOWN",
          "--cap-add",
          "FOWNER",
          "--cap-add",
          "DAC_OVERRIDE",
          "--memory",
          "64m",
          "--pids-limit",
          "32",
          "--user",
          "0:0",
          "--mount",
          `type=volume,src=${name},dst=/state`,
          "--mount",
          `type=bind,src=${dir},dst=/seed,readonly`,
          "--entrypoint",
          "node",
          this.config.image,
          "--input-type=module",
          "-e",
          code,
          String(this.config.uid),
          String(this.config.gid),
        ],
        10000,
      );
    } catch {
      throw new RuntimeError("volume_state_invalid");
    }
  }
  async volumeUsage(d) {
    const code = `import fs from 'node:fs/promises';async function size(dir){let total=0;for(const e of await fs.readdir(dir,{withFileTypes:true})){try{if(e.isDirectory())total+=await size(dir+'/'+e.name);else if(e.isFile())total+=(await fs.lstat(dir+'/'+e.name)).size}catch(x){if(x.code!=='ENOENT')throw x}if(total>${this.config.diskBytes})break}return total}process.stdout.write(String(await size('/state')))`;
    const running = (await this.inspect(this.name(d)))?.State?.Running;
    const args = running
      ? [
          "exec",
          "--user",
          String(this.config.uid),
          this.name(d),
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
          this.config.uid + ":" + this.config.gid,
          "--mount",
          `type=volume,src=${this.volumeName(d)},dst=/state,readonly`,
          "--entrypoint",
          "node",
          this.config.image,
          "--input-type=module",
          "-e",
          code,
        ];
    const value = await this.docker(args, 10000);
    if (!/^[0-9]+$/.test(value))
      throw new RuntimeError("runtime_disk_check_failed");
    return Number(value);
  }
  verifyContainer(info, d) {
    const labels = info?.Config?.Labels ?? {};
    if (
      info.Image !== this.config.image ||
      (labels["ai.clyna.studyc.namespace"] ?? "") !==
        (this.config.namespace ?? "") ||
      labels["ai.clyna.studyc.runtime_key"] !== d.runtime_key ||
      labels["ai.clyna.studyc.user_id"] !== d.user_id ||
      labels["ai.clyna.studyc.epoch"] !== String(d.epoch)
    )
      throw new RuntimeError("container_owner_mismatch");
  }
  async connection(info, d) {
    this.verifyContainer(info, d);
    if (!info.State.Running)
      throw new RuntimeError(
        info.State.OOMKilled ? "runtime_oom" : "runtime_stopped",
      );
    const binding = info.NetworkSettings?.Ports?.["4500/tcp"];
    if (
      !Array.isArray(binding) ||
      binding.length !== 1 ||
      binding[0].HostIp !== "127.0.0.1" ||
      !/^\d{4,5}$/.test(binding[0].HostPort)
    )
      throw new RuntimeError("runtime_port_invalid");
    const token = (
        await readFile(join(this.directory(d), ".control-token"), "utf8")
      ).trim(),
      port = Number(binding[0].HostPort);
    const response = await fetch(`http://127.0.0.1:${port}/app-server-info`, {
      headers: { authorization: "Bearer " + token },
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) throw new RuntimeError("runtime_not_ready");
    const metadata = await response.json();
    // Exact live protocol field names are validated in the container acceptance.
    const version =
      metadata.version ??
      metadata.letta_code_version ??
      metadata.lettaCodeVersion;
    if (
      version !== "0.34.77" ||
      metadata.backend !== "local" ||
      metadata.protocol_version !== 1 ||
      metadata.capabilities?.runtime_start !== true ||
      metadata.capabilities?.split_channels !== false
    )
      throw new RuntimeError("runtime_version_mismatch");
    return {
      runtimeId: d.id,
      url: `ws://127.0.0.1:${port}/ws`,
      authToken: token,
      status: "ready",
      epoch: d.epoch,
    };
  }
  async prepare(raw) {
    const d = descriptor(raw);
    return this.serial(d, async () => {
      if (this.closed) throw new RuntimeError("manager_stopped");
      const dir = await this.verifyState(d);
      return {
        runtimeId: d.id,
        epoch: d.epoch,
        status: "prepared",
        inferenceToken: (
          await readFile(join(dir, ".inference-token"), "utf8")
        ).trim(),
      };
    });
  }
  async project(raw, projection) {
    const d = descriptor(raw),
      x = validateProjection(projection, d.epoch);
    return this.serial(d, async () => {
      await this.verifyState(d);
      try {
        const result = JSON.parse(
          await this.docker(
            [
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
              this.config.uid + ":" + this.config.gid,
              "--mount",
              `type=volume,src=${this.volumeName(d)},dst=/state`,
              "--entrypoint",
              "node",
              this.config.image,
              "--input-type=module",
              "-e",
              projectionWriter,
              Buffer.from(JSON.stringify(x)).toString("base64url"),
            ],
            10000,
          ),
        );
        if (
          result.sha256 !== x.sha256 ||
          result.profileVersion !== x.payload.profileVersion
        )
          throw Error();
        return {
          runtimeId: d.id,
          epoch: d.epoch,
          status: "projected",
          profileVersion: result.profileVersion,
          sha256: result.sha256,
        };
      } catch {
        throw new RuntimeError("profile_projection_failed");
      }
    });
  }
  async retire(raw) {
    const d = descriptor(raw);
    await this.serial(d, async () => {
      const dir = this.directory(d);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const stat = await lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077)
        throw new RuntimeError("private_state_required");
      const marker = await readFile(join(dir, "runtime.json"), "utf8").catch(
        (e) => {
          if (e.code === "ENOENT") return null;
          throw e;
        },
      );
      if (
        marker &&
        JSON.stringify(descriptor(JSON.parse(marker))) !== JSON.stringify(d)
      )
        throw new RuntimeError("runtime_owner_mismatch");
      const f = await open(
        join(dir, "retired.json"),
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_TRUNC |
          constants.O_NOFOLLOW |
          constants.O_NONBLOCK,
        0o600,
      );
      try {
        await f.writeFile(JSON.stringify(d));
        await f.sync();
      } finally {
        await f.close();
      }
      const parent = await open(dir, constants.O_RDONLY);
      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
    });
    return this.stop(d, "retired");
  }
  async ensure(raw) {
    const d = descriptor(raw);
    const run = this.capacityChain.then(() =>
      this.serial(d, async () => {
        if (this.closed) throw new RuntimeError("manager_stopped");
        const dir = await this.verifyState(d),
          name = this.name(d);
        this.access.set(name, Date.now());
        let info = await this.inspect(name);
        if (info) {
          this.verifyContainer(info, d);
          if (info.State.Running) {
            try {
              return await this.connection(info, d);
            } catch (e) {
              if (e.code === "runtime_version_mismatch") throw e;
            }
          }
          await this.docker(["rm", "-f", name]);
        }
        const active = (
          await this.docker([
            "ps",
            "--filter",
            "label=ai.clyna.studyc.managed=1",
            "--format",
            "{{.Names}}",
          ])
        )
          .split("\n")
          .filter(Boolean);
        if (
          active.filter((n) =>
            this.config.namespace
              ? n.startsWith("studyc-letta-" + this.config.namespace + "-")
              : !n.startsWith("studyc-letta-restore-"),
          ).length >= this.config.maxRunning
        )
          throw new RuntimeError("runtime_capacity");
        const network =
          "studyc-letta-net-" +
          (this.config.namespace ? this.config.namespace + "-" : "") +
          d.runtime_key;
        const net = await this.inspect(network);
        if (net) {
          if (
            net.Labels?.["ai.clyna.studyc.runtime_key"] !== d.runtime_key ||
            net.Labels?.["ai.clyna.studyc.user_id"] !== d.user_id
          )
            throw new RuntimeError("network_owner_mismatch");
        } else
          await this.docker([
            "network",
            "create",
            "--label",
            "ai.clyna.studyc.managed=1",
            ...(this.config.namespace
              ? [
                  "--label",
                  "ai.clyna.studyc.namespace=" + this.config.namespace,
                ]
              : []),
            "--label",
            "ai.clyna.studyc.runtime_key=" + d.runtime_key,
            "--label",
            "ai.clyna.studyc.user_id=" + d.user_id,
            network,
          ]);
        const args = [
          "run",
          "--detach",
          "--name",
          name,
          "--label",
          "ai.clyna.studyc.managed=1",
          ...(this.config.namespace
            ? ["--label", "ai.clyna.studyc.namespace=" + this.config.namespace]
            : []),
          "--label",
          "ai.clyna.studyc.runtime_key=" + d.runtime_key,
          "--label",
          "ai.clyna.studyc.user_id=" + d.user_id,
          "--label",
          "ai.clyna.studyc.epoch=" + d.epoch,
          "--network",
          network,
          "--add-host",
          "host.docker.internal:host-gateway",
          "--publish",
          "127.0.0.1::4500",
          "--read-only",
          "--security-opt",
          "no-new-privileges",
          "--cap-drop",
          "ALL",
          ...["NET_ADMIN", "SETUID", "SETGID", "SETPCAP"].flatMap((cap) => [
            "--cap-add",
            cap,
          ]),
          "--memory",
          this.config.memoryMiB + "m",
          "--memory-swap",
          this.config.memoryMiB + "m",
          "--cpus",
          String(this.config.cpus),
          "--pids-limit",
          String(this.config.pids),
          "--ulimit",
          "nofile=256:256",
          "--tmpfs",
          "/tmp:rw,nosuid,noexec,size=32m",
          "--mount",
          `type=volume,src=${this.volumeName(d)},dst=/state`,
          "--env",
          "STUDYC_RUNTIME_UID=" + this.config.uid,
          "--env",
          "STUDYC_RUNTIME_GID=" + this.config.gid,
          "--env",
          "STUDYC_INFERENCE_PORT=" + this.config.inferencePort,
          this.config.image,
        ];
        try {
          await this.docker(args, 15000);
          const deadline = Date.now() + this.config.startupMs;
          while (Date.now() < deadline) {
            info = await this.inspect(name);
            if (!info?.State.Running)
              throw new RuntimeError(
                info?.State.OOMKilled ? "runtime_oom" : "runtime_start_failed",
              );
            try {
              return await this.connection(info, d);
            } catch (e) {
              if (e.code === "runtime_version_mismatch") throw e;
            }
            await new Promise((done) => setTimeout(done, 100));
          }
          throw new RuntimeError("runtime_start_timeout");
        } catch (e) {
          await this.docker(["rm", "-f", name]).catch(() => {});
          await this.docker(["network", "rm", network]).catch(() => {});
          throw e instanceof RuntimeError ? e : new RuntimeError();
        }
      }),
    );
    this.capacityChain = run.catch(() => {});
    return run;
  }
  async stop(raw, reason = "idle") {
    const d = descriptor(raw);
    return this.serial(d, async () => {
      const marker = await readFile(
        join(this.directory(d), "runtime.json"),
        "utf8",
      ).catch((e) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
      if (
        marker &&
        JSON.stringify(descriptor(JSON.parse(marker))) !== JSON.stringify(d)
      )
        throw new RuntimeError("runtime_owner_mismatch");
      const name = this.name(d),
        info = await this.inspect(name);
      if (info) {
        this.verifyContainer(info, d);
        if (info.State.Running)
          await this.docker(["stop", "--time", "10", name], 15000);
        const final = await this.inspect(name);
        if (final?.State.Running)
          throw new RuntimeError("runtime_stop_unconfirmed");
        await this.docker(["rm", name]);
      }
      await this.docker([
        "network",
        "rm",
        "studyc-letta-net-" +
          (this.config.namespace ? this.config.namespace + "-" : "") +
          d.runtime_key,
      ]).catch(() => {});
      this.access.delete(name);
      return { runtimeId: d.id, status: "stopped", reason };
    });
  }
  async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const dirs = await readdir(join(this.config.stateRoot, "runtimes"));
      for (const key of dirs) {
        if (!uuid.test(key)) continue;
        let d;
        try {
          d = descriptor(
            JSON.parse(
              await readFile(
                join(this.config.stateRoot, "runtimes", key, "runtime.json"),
                "utf8",
              ),
            ),
          );
        } catch {
          continue;
        }
        if (this.pending.has(key)) continue;
        const name = this.name(d),
          info = await this.inspect(name);
        if (!info?.State.Running) continue;
        this.verifyContainer(info, d);
        const over = (await this.volumeUsage(d)) > this.config.diskBytes,
          idle = Date.now() - (this.access.get(name) ?? 0) > this.config.idleMs;
        if (over || idle) await this.stop(d, over ? "disk_limit" : "idle");
      }
    } finally {
      this.sweeping = false;
    }
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.capacityChain;
    await Promise.allSettled([...this.pending.values()]);
    const descriptors = [];
    for (const key of await readdir(join(this.config.stateRoot, "runtimes"))) {
      if (!uuid.test(key)) continue;
      try {
        descriptors.push(
          descriptor(
            JSON.parse(
              await readFile(
                join(this.config.stateRoot, "runtimes", key, "runtime.json"),
                "utf8",
              ),
            ),
          ),
        );
      } catch {}
    }
    const stopped = await Promise.allSettled(
      descriptors.map((d) => this.stop(d, "manager_shutdown")),
    );
    await this.releaseLock();
    if (stopped.some((result) => result.status === "rejected"))
      throw new RuntimeError("runtime_shutdown_unconfirmed");
  }
  async acquireLock() {
    const path = join(this.config.stateRoot, "manager.lock");
    this.lockNonce = randomBytes(16).toString("hex");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const file = await open(path, "wx", 0o600);
        try {
          await file.writeFile(
            JSON.stringify({ pid: process.pid, nonce: this.lockNonce }),
          );
        } finally {
          await file.close();
        }
        return;
      } catch (error) {
        if (error.code !== "EEXIST")
          throw new RuntimeError("manager_lock_failed");
        let old;
        try {
          old = JSON.parse(await readFile(path, "utf8"));
          if (!Number.isInteger(old.pid) || old.pid < 1) throw Error();
        } catch {
          throw new RuntimeError("manager_lock_invalid");
        }
        try {
          process.kill(old.pid, 0);
        } catch (e) {
          if (e.code === "ESRCH") {
            await unlink(path);
            continue;
          }
        }
        throw new RuntimeError("manager_already_running");
      }
    }
    throw new RuntimeError("manager_lock_failed");
  }
  async releaseLock() {
    const path = join(this.config.stateRoot, "manager.lock");
    try {
      const old = JSON.parse(await readFile(path, "utf8"));
      if (old.pid === process.pid && old.nonce === this.lockNonce)
        await unlink(path);
    } catch {}
  }
}
