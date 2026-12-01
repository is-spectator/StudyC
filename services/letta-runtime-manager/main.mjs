import http from "node:http";
import { open, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import { createVerifier, responseMac } from "./auth.mjs";
import { RuntimeManager, RuntimeError } from "./manager.mjs";
async function privateJson(path) {
  if (!isAbsolute(path ?? "")) throw Error();
  const f = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > 16384 || (stat.mode & 0o077) !== 0)
      throw Error();
    return JSON.parse(await f.readFile("utf8"));
  } finally {
    await f.close();
  }
}
export async function createManagerServer(manager, key, { port = 18982 } = {}) {
  const verify = createVerifier(key),
    server = http.createServer(
      { requestTimeout: 5000, headersTimeout: 5000 },
      async (req, res) => {
        let verified = false;
        const reply = (status, value) => {
          const body = JSON.stringify(value);
          if (verified)
            res.setHeader(
              "X-StudyC-Response-Mac",
              responseMac(key, req.headers["x-studyc-nonce"], status, body),
            );
          res.writeHead(status, {
            "content-type": "application/json",
            "cache-control": "no-store",
          });
          res.end(body);
        };
        try {
          if (
            req.headers.origin ||
            req.method !== "POST" ||
            ![
              "/internal/runtimes/prepare",
              "/internal/runtimes/ensure",
              "/internal/runtimes/stop",
              "/internal/runtimes/retire",
              "/internal/runtimes/project",
            ].includes(req.url)
          ) {
            reply(403, { error: { code: "internal_only" } });
            return;
          }
          const chunks = [];
          let length = 0;
          for await (const chunk of req) {
            length += chunk.length;
            if (length > 8192) {
              reply(413, { error: { code: "payload_too_large" } });
              return;
            }
            chunks.push(chunk);
          }
          const raw = Buffer.concat(chunks).toString("utf8");
          if (!verify(req.headers, req.method, req.url, raw)) {
            reply(403, { error: { code: "manager_auth_failed" } });
            return;
          }
          verified = true;
          const descriptor = JSON.parse(raw);
          if (
            req.url.endsWith("/project") &&
            Object.keys(descriptor ?? {})
              .sort()
              .join(",") !== "projection,runtime"
          )
            throw new RuntimeError("invalid_descriptor");
          const result = req.url.endsWith("/project")
            ? await manager.project(descriptor.runtime, descriptor.projection)
            : req.url.endsWith("/retire")
              ? await manager.retire(descriptor)
              : req.url.endsWith("/prepare")
                ? await manager.prepare(descriptor)
                : req.url.endsWith("/ensure")
                  ? await manager.ensure(descriptor)
                  : await manager.stop(descriptor, "requested");
          reply(200, result);
        } catch (error) {
          reply(
            error instanceof RuntimeError &&
              [
                "invalid_descriptor",
                "runtime_owner_mismatch",
                "container_owner_mismatch",
              ].includes(error.code)
              ? 409
              : 503,
            {
              error: {
                code:
                  error instanceof RuntimeError
                    ? error.code
                    : "runtime_unavailable",
              },
            },
          );
        }
      },
    );
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", done);
  });
  return server;
}
if (process.argv[1]?.endsWith("/main.mjs")) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== "--config")
      throw Error();
    const config = await privateJson(process.argv[3]),
      secrets = await privateJson(config.managerKeyFile);
    if (
      Object.keys(secrets).join(",") !== "MANAGER_AUTH_KEY" ||
      !/^[A-Za-z0-9_-]{43}$/.test(secrets.MANAGER_AUTH_KEY)
    )
      throw Error();
    if (
      !Number.isInteger(config.port) ||
      config.port < 1024 ||
      config.port > 65535
    )
      throw Error();
    const manager = new RuntimeManager(config);
    await manager.initialise();
    const server = await createManagerServer(
      manager,
      Buffer.from(secrets.MANAGER_AUTH_KEY, "base64url"),
      { port: config.port },
    );
    console.log(
      JSON.stringify({ event: "runtime_manager_ready", port: config.port }),
    );
    let closing = false;
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => {
        if (closing) return;
        closing = true;
        server.close(
          () =>
            void manager.close().then(
              () => process.exit(0),
              () => {
                console.error(
                  JSON.stringify({ event: "runtime_shutdown_unconfirmed" }),
                );
                process.exit(1);
              },
            ),
        );
        setTimeout(() => process.exit(1), 15000).unref();
      });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "runtime_manager_startup_failed",
        code:
          error instanceof RuntimeError ? error.code : "invalid_configuration",
      }),
    );
    process.exitCode = 1;
  }
}
