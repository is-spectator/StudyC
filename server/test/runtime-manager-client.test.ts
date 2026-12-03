import { describe, it, expect, vi } from "vitest";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  RuntimeManagerClient,
  runtimeManagerFromEnv,
} from "../src/letta/runtime-manager-client.js";
const key = randomBytes(32),
  descriptor = {
    id: randomUUID(),
    user_id: randomUUID(),
    runtime_key: randomUUID(),
    epoch: 1,
  };
const data = {
  runtimeId: descriptor.id,
  url: "ws://127.0.0.1:32500/ws",
  authToken: randomBytes(32).toString("base64url"),
  status: "ready",
  epoch: 1,
};
function transport(
  value: unknown = data,
  options: { signed?: boolean; status?: number } = {},
) {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const nonce = new Headers(init?.headers).get("x-studyc-nonce")!,
      body = JSON.stringify(value),
      status = options.status ?? 200;
    return new Response(body, {
      status,
      headers:
        options.signed === false
          ? {}
          : {
              "x-studyc-response-mac": createHmac("sha256", key)
                .update(["response", nonce, String(status), body].join("\n"))
                .digest("hex"),
            },
    });
  });
}
describe("private authenticated runtime manager client", () => {
  it("cancels an oversized response stream before parsing or returning a capability", async () => {
    let cancelled = false;
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(9000));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    );
    await expect(
      new RuntimeManagerClient("http://127.0.0.1:18982", key, fetch).ensure(
        descriptor,
      ),
    ).rejects.toMatchObject({ code: "manager_response_invalid" });
    expect(cancelled).toBe(true);
  });
  it("signs only the server descriptor and authenticates the returned connection before SDK use", async () => {
    const fetch = transport(),
      client = new RuntimeManagerClient("http://127.0.0.1:18982", key, fetch);
    expect(await client.ensure(descriptor)).toEqual(data);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:18982/internal/runtimes/ensure");
    expect(JSON.parse(String(init?.body))).toEqual(descriptor);
    expect(init?.redirect).toBe("error");
    const h = new Headers(init?.headers),
      expected = createHmac("sha256", key)
        .update(
          [
            "POST",
            "/internal/runtimes/ensure",
            h.get("x-studyc-timestamp"),
            h.get("x-studyc-nonce"),
            init?.body,
          ].join("\n"),
        )
        .digest("hex");
    expect(h.get("authorization")).toBe("StudyC-HMAC " + expected);
    expect(JSON.stringify(client)).not.toContain(key.toString("base64url"));
  });
  it("rejects forged/unsigned responses and wrong owner/epoch/unsafe URLs even when signed", async () => {
    await expect(
      new RuntimeManagerClient(
        "http://127.0.0.1:18982",
        key,
        transport(data, { signed: false }),
      ).ensure(descriptor),
    ).rejects.toMatchObject({ code: "manager_response_invalid" });
    for (const value of [
      { ...data, runtimeId: randomUUID() },
      { ...data, epoch: 2 },
      { ...data, url: "ws://evil.test/ws" },
      { ...data, url: "ws://127.0.0.1:32500/ws?token=private" },
      { ...data, authToken: "bad" },
    ])
      await expect(
        new RuntimeManagerClient(
          "http://127.0.0.1:18982",
          key,
          transport(value),
        ).ensure(descriptor),
      ).rejects.toMatchObject({ code: "manager_response_invalid" });
  });
  it("never accepts caller URLs or silently enables the manager", () => {
    for (const url of [
      "http://localhost:18982",
      "https://127.0.0.1:18982",
      "http://127.0.0.1:18982/other",
      "http://x@127.0.0.1:18982",
      "http://evil.test:18982",
    ])
      expect(() => new RuntimeManagerClient(url, key)).toThrow();
    expect(runtimeManagerFromEnv({})).toBeNull();
    expect(() =>
      runtimeManagerFromEnv({ STUDYC_LETTA_ENABLED: "TRUE" }),
    ).toThrow();
    expect(() =>
      runtimeManagerFromEnv({ STUDYC_LETTA_ENABLED: "true" }),
    ).toThrow();
  });
  it("requires confirmed container stop and preserves only safe manager error codes", async () => {
    const client = new RuntimeManagerClient(
      "http://127.0.0.1:18982",
      key,
      transport({ runtimeId: descriptor.id, status: "stopping" }),
    );
    await expect(client.stop(descriptor)).rejects.toMatchObject({
      code: "runtime_stop_unconfirmed",
    });
    await expect(
      new RuntimeManagerClient(
        "http://127.0.0.1:18982",
        key,
        transport({ error: { code: "runtime_oom" } }, { status: 503 }),
      ).ensure(descriptor),
    ).rejects.toMatchObject({ code: "runtime_oom" });
  });
});
