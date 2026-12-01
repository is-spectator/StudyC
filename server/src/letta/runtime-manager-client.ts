import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  constants,
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
} from "node:fs";
import { isAbsolute } from "node:path";
import type { RuntimeMapping } from "./mappings.js";
export class RuntimeManagerError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export type RuntimeDescriptor = Pick<
  RuntimeMapping,
  "id" | "user_id" | "epoch" | "runtime_key"
>;
export type RuntimeConnection = {
  runtimeId: string;
  url: string;
  authToken: string;
  status: "ready";
  epoch: number;
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export class RuntimeManagerClient {
  #key: Buffer;
  #url: string;
  #transport: typeof fetch;
  constructor(url: string, key: Buffer, transport: typeof fetch = fetch) {
    const target = new URL(url);
    if (
      target.protocol !== "http:" ||
      target.hostname !== "127.0.0.1" ||
      !/^\d{4,5}$/.test(target.port) ||
      Number(target.port) > 65535 ||
      target.pathname !== "/" ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      key.length !== 32
    )
      throw new Error("Invalid private runtime manager configuration");
    this.#url = target.origin;
    this.#key = Buffer.from(key);
    this.#transport = transport;
  }
  async #request(
    action: "prepare" | "ensure" | "stop" | "retire" | "project",
    runtime: RuntimeDescriptor,
    projection?: unknown,
  ): Promise<unknown> {
    if (
      ![runtime.id, runtime.user_id, runtime.runtime_key].every((x) =>
        uuid.test(x),
      ) ||
      !Number.isInteger(runtime.epoch) ||
      runtime.epoch < 1
    )
      throw new RuntimeManagerError("invalid_descriptor");
    const path = "/internal/runtimes/" + action,
      descriptor = {
        id: runtime.id,
        user_id: runtime.user_id,
        epoch: runtime.epoch,
        runtime_key: runtime.runtime_key,
      },
      body = JSON.stringify(
        action === "project" ? { runtime: descriptor, projection } : descriptor,
      ),
      timestamp = String(Date.now()),
      nonce = randomUUID();
    const mac = createHmac("sha256", this.#key)
      .update(["POST", path, timestamp, nonce, body].join("\n"))
      .digest("hex");
    let response: Response;
    try {
      response = await this.#transport(this.#url + path, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          "x-studyc-timestamp": timestamp,
          "x-studyc-nonce": nonce,
          authorization: "StudyC-HMAC " + mac,
        },
        body,
        signal: AbortSignal.timeout(55_000),
      });
    } catch {
      throw new RuntimeManagerError("manager_unreachable");
    }
    let text: string;
    try {
      const reader = response.body?.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      if (reader) {
        try {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 16384) {
              void reader.cancel().catch(() => {});
              throw new Error();
            }
            chunks.push(part.value);
          }
        } finally {
          reader.releaseLock();
        }
      }
      text = Buffer.concat(chunks).toString("utf8");
    } catch {
      throw new RuntimeManagerError("manager_response_invalid");
    }
    if (Buffer.byteLength(text) > 16384)
      throw new RuntimeManagerError("manager_response_invalid");
    const expected = createHmac("sha256", this.#key)
        .update(["response", nonce, String(response.status), text].join("\n"))
        .digest("hex"),
      actual = response.headers.get("x-studyc-response-mac") ?? "";
    if (
      !/^[a-f0-9]{64}$/.test(actual) ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
    )
      throw new RuntimeManagerError("manager_response_invalid");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new RuntimeManagerError("manager_response_invalid");
    }
    if (!response.ok) {
      const code = (value as { error?: { code?: unknown } })?.error?.code;
      throw new RuntimeManagerError(
        typeof code === "string" && /^[a-z_]{1,80}$/.test(code)
          ? code
          : "runtime_unavailable",
      );
    }
    return value;
  }
  async ensure(runtime: RuntimeDescriptor): Promise<RuntimeConnection> {
    const value = (await this.#request("ensure", runtime)) as RuntimeConnection;
    if (
      !value ||
      value.runtimeId !== runtime.id ||
      value.epoch !== runtime.epoch ||
      value.status !== "ready" ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.authToken)
    )
      throw new RuntimeManagerError("manager_response_invalid");
    let url: URL;
    try {
      url = new URL(value.url);
    } catch {
      throw new RuntimeManagerError("manager_response_invalid");
    }
    if (
      url.protocol !== "ws:" ||
      url.hostname !== "127.0.0.1" ||
      !/^\d{4,5}$/.test(url.port) ||
      Number(url.port) > 65535 ||
      url.pathname !== "/ws" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new RuntimeManagerError("manager_response_invalid");
    return value;
  }
  async prepare(runtime: RuntimeDescriptor) {
    const value = (await this.#request("prepare", runtime)) as {
      runtimeId: string;
      epoch: number;
      status: "prepared";
      inferenceToken: string;
    };
    if (
      value?.runtimeId !== runtime.id ||
      value.epoch !== runtime.epoch ||
      value.status !== "prepared" ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.inferenceToken)
    )
      throw new RuntimeManagerError("manager_response_invalid");
    return value;
  }
  async project(
    runtime: RuntimeDescriptor,
    projection: {
      schemaVersion: number;
      epoch: number;
      profileVersion: number;
      fields: unknown;
    },
  ) {
    const value = (await this.#request("project", runtime, projection)) as {
      runtimeId: string;
      epoch: number;
      status: string;
      profileVersion: number;
      sha256: string;
    };
    if (
      value?.runtimeId !== runtime.id ||
      value.epoch !== runtime.epoch ||
      value.status !== "projected" ||
      value.profileVersion !== projection.profileVersion ||
      !/^[a-f0-9]{64}$/.test(value.sha256)
    )
      throw new RuntimeManagerError("manager_response_invalid");
    return value;
  }
  async retire(runtime: RuntimeDescriptor) {
    const value = (await this.#request("retire", runtime)) as {
      runtimeId: string;
      status: string;
    };
    if (value?.runtimeId !== runtime.id || value.status !== "stopped")
      throw new RuntimeManagerError("runtime_stop_unconfirmed");
    return value;
  }
  async stop(runtime: RuntimeDescriptor) {
    const value = (await this.#request("stop", runtime)) as {
      runtimeId: string;
      status: string;
    };
    if (value?.runtimeId !== runtime.id || value.status !== "stopped")
      throw new RuntimeManagerError("runtime_stop_unconfirmed");
    return value;
  }
}
export function runtimeManagerFromEnv(env: NodeJS.ProcessEnv = process.env) {
  if (
    env.STUDYC_LETTA_ENABLED === undefined ||
    env.STUDYC_LETTA_ENABLED === "false"
  )
    return null;
  if (env.STUDYC_LETTA_ENABLED !== "true") throw Error("Invalid Letta switch");
  const path = env.STUDYC_LETTA_MANAGER_SECRETS_FILE;
  if (!path || !isAbsolute(path))
    throw Error("Invalid private runtime manager configuration");
  let key: string;
  try {
    const fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0)
        throw Error();
      const parsed = JSON.parse(readFileSync(fd, "utf8"));
      if (
        Object.keys(parsed).join(",") !== "MANAGER_AUTH_KEY" ||
        !/^[A-Za-z0-9_-]{43}$/.test(parsed.MANAGER_AUTH_KEY)
      )
        throw Error();
      key = parsed.MANAGER_AUTH_KEY;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw Error("Invalid private runtime manager configuration");
  }
  return new RuntimeManagerClient(
    env.STUDYC_LETTA_MANAGER_URL ?? "http://127.0.0.1:18982",
    Buffer.from(key, "base64url"),
  );
}
