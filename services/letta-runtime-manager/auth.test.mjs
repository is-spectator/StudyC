import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { requestMac, createVerifier } from "./auth.mjs";
import { createManagerServer } from "./main.mjs";
import { descriptor, RuntimeManager, containerFailure } from "./manager.mjs";
const key = randomBytes(32);
test("Docker unavailability never proves that a container stopped", async () => {
  assert.equal(
    containerFailure(["inspect", "runtime"], {
      code: 1,
      stderr: "Error: No such object: runtime\n",
    }).code,
    "container_object_missing",
  );
  for (const error of [
    { code: 1, stderr: "Cannot connect to the Docker daemon" },
    { code: 1, stderr: "permission denied" },
    { code: "ETIMEDOUT", stderr: "Error: No such object: runtime" },
  ])
    assert.equal(
      containerFailure(["inspect", "runtime"], error).code,
      "container_command_failed",
    );
  const manager = new RuntimeManager({
    stateRoot: "/private",
    image: "sha256:" + "a".repeat(64),
    inferencePort: 18984,
    uid: 501,
    gid: 20,
  });
  manager.docker = async () => {
    throw containerFailure(["inspect", "runtime"], {
      code: 1,
      stderr: "Cannot connect to the Docker daemon",
    });
  };
  await assert.rejects(manager.inspect("runtime"), {
    code: "container_command_failed",
  });
});
function headers(path, body, time = Date.now(), nonce = randomUUID()) {
  const timestamp = String(time);
  return {
    "content-type": "application/json",
    "x-studyc-timestamp": timestamp,
    "x-studyc-nonce": nonce,
    authorization:
      "StudyC-HMAC " + requestMac(key, "POST", path, timestamp, nonce, body),
  };
}
test("auth binds method, exact body, target, timestamp and single-use nonce", () => {
  const now = Date.now(),
    verify = createVerifier(key, () => now),
    body = "{}",
    h = headers("/internal/runtimes/ensure", body, now);
  assert(!verify(h, "GET", "/internal/runtimes/ensure", body));
  assert(!verify(h, "POST", "/internal/runtimes/stop", body));
  assert(
    !verify(h, "POST", "/internal/runtimes/ensure", '{"user_id":"forged"}'),
  );
  assert(verify(h, "POST", "/internal/runtimes/ensure", body));
  assert(!verify(h, "POST", "/internal/runtimes/ensure", body));
  assert(
    !verify(
      headers("/internal/runtimes/ensure", body, now - 31000),
      "POST",
      "/internal/runtimes/ensure",
      body,
    ),
  );
});
test("rejects browser/origin, unsigned, forged and replayed management requests", async () => {
  let calls = 0;
  const manager = {
      ensure: async () => {
        calls++;
        return { status: "ready" };
      },
      stop: async () => ({ status: "stopped" }),
    },
    server = await createManagerServer(manager, key, { port: 0 }),
    base = `http://127.0.0.1:${server.address().port}`,
    path = "/internal/runtimes/ensure",
    body = "{}";
  try {
    assert.equal(
      (await fetch(base + path, { method: "POST", body })).status,
      403,
    );
    const h = headers(path, body);
    assert.equal(
      (
        await fetch(base + path, {
          method: "POST",
          headers: { ...h, origin: "http://localhost" },
          body,
        })
      ).status,
      403,
    );
    assert.equal(calls, 0);
    assert.equal(
      (await fetch(base + path, { method: "POST", headers: h, body })).status,
      200,
    );
    assert.equal(
      (await fetch(base + path, { method: "POST", headers: h, body })).status,
      403,
    );
    assert.equal(calls, 1);
    assert.equal(
      (
        await fetch(base + "/internal/runtimes/stop", {
          method: "POST",
          headers: h,
          body,
        })
      ).status,
      403,
    );
  } finally {
    await new Promise((done) => server.close(done));
  }
});
test("descriptor has only server-generated IDs; caller cannot choose host paths, image or commands", () => {
  const good = {
    id: randomUUID(),
    runtime_key: randomUUID(),
    user_id: randomUUID(),
    epoch: 1,
  };
  assert.deepEqual(descriptor(good), good);
  for (const bad of [
    { ...good, path: "/tmp" },
    { ...good, image: "arbitrary" },
    { ...good, runtime_key: "../../secrets" },
    { ...good, epoch: 0 },
    { ...good, command: "sh" },
  ])
    assert.throws(() => descriptor(bad));
  assert.throws(
    () =>
      new RuntimeManager({
        stateRoot: "/private",
        image: "node:latest",
        inferencePort: 18983,
        uid: 501,
        gid: 20,
      }),
  );
});
