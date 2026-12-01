import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { GenerationError } from "../src/generation/types.js";
import { lettaFixture } from "./letta-fixture.js";
import {
  decodeModelWire,
  LettaInferenceGateway,
  startLettaInferenceGateway,
} from "../src/letta/inference-gateway.js";
import { LettaToolGateway } from "../src/letta/tools.js";
import { createPassageGrounding } from "../src/generation/passage-grounding.js";
import {
  generationResultSchema,
  validateGenerationOutput,
} from "../src/generation/provider.js";
const key = "synthetic-unit-test-key-never-for-real-traffic";
function response(
  tool?: { id: string; name: string; args: unknown },
  stream = false,
) {
  const message = tool
    ? {
        content: null,
        tool_calls: [
          {
            index: 0,
            id: tool.id,
            type: "function",
            function: { name: tool.name, arguments: JSON.stringify(tool.args) },
          },
        ],
      }
    : { content: "response" };
  const result = {
    id: "chatcmpl-unit-test",
    choices: [{ index: 0, ...(stream ? { delta: message } : { message }) }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  };
  return new Response(
    stream
      ? "data: " + JSON.stringify(result) + "\n\ndata: [DONE]\n\n"
      : JSON.stringify(result),
    {
      headers: {
        "content-type": stream ? "text/event-stream" : "application/json",
      },
    },
  );
}
describe("Letta per-model inference gateway with real DB ledger and tool tickets", () => {
  let f: Awaited<ReturnType<typeof lettaFixture>>,
    api: Awaited<ReturnType<typeof startLettaInferenceGateway>>,
    upstream: ReturnType<typeof vi.fn<typeof fetch>>,
    base: string;
  beforeEach(async () => {
    f = await lettaFixture();
    upstream = vi.fn<typeof fetch>(async () => response());
    api = await startLettaInferenceGateway(
      new LettaInferenceGateway(f.db, f.ledger, key, upstream),
      { port: 0, host: "127.0.0.1" },
    );
    base = "http://127.0.0.1:" + api.port;
  }, 30000);
  afterEach(async () => {
    await api.close();
    await f.db.close();
  });
  const request = () => ({
    model: f.config.model,
    stream: false,
    messages: [{ role: "user", content: "question" }],
    tools: new LettaToolGateway(f.db, f.claim, f.submission.id)
      .definitions()
      .map((d) => ({
        type: "function",
        function: {
          name: d.name,
          description: d.description,
          parameters: d.inputSchema,
        },
      })),
  });
  const post = (body: unknown = request(), token = f.token) =>
    fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  it("authenticates catalog separately; rejects browsers, forged tokens and caller model/schema changes before spending", async () => {
    expect((await fetch(base + "/v1/models")).status).toBe(403);
    expect(
      (
        await fetch(base + "/v1/models", {
          headers: { authorization: "Bearer " + f.token },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(base + "/v1/models", {
          headers: {
            authorization: "Bearer " + f.token,
            origin: "http://localhost",
          },
        })
      ).status,
    ).toBe(403);
    expect((await post(request(), "x".repeat(43))).status).toBe(503);
    expect((await post({ ...request(), model: "other-model" })).status).toBe(
      503,
    );
    const wrong = request();
    wrong.tools[0]!.function.parameters = { type: "object" } as any;
    expect((await post(wrong)).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
    expect(await f.db.query("SELECT id FROM study_ai_calls")).toHaveLength(0);
  });
  it("charges every round, reserves read tools before dispatch and counts the SDK serializer in the same four-tool budget", async () => {
    const readId = "call_read_1";
    upstream.mockResolvedValueOnce(
      response(
        { id: readId, name: "study_material", args: { sourceIds: ["s1"] } },
        true,
      ),
    );
    const first = await post({ ...request(), stream: true });
    expect(first.status).toBe(200);
    await first.text();
    const [ticket] = await f.db.query<{ checkpoint: any }>(
      "SELECT checkpoint FROM study_letta_events WHERE kind='tool'",
    );
    expect(ticket!.checkpoint.state).toBe("authorized");
    expect(
      await f.tools.invoke(readId, "study_material", { sourceIds: ["s1"] }),
    ).toMatchObject({ ok: true });
    expect(
      await f.tools.invoke(readId, "study_material", { sourceIds: ["s1"] }),
    ).toMatchObject({ ok: false, error: { code: "tool_duplicate" } });
    const grounding = createPassageGrounding(
      f.claim.snapshot,
      generationResultSchema(f.claim.snapshot),
    );
    const payload = {
      answer: "不透水路面会减少下渗并增加径流。",
      citations: [{ evidenceId: "s1-p1" }],
      insufficientEvidence: false,
    };
    const serializer = {
      type: "function",
      function: { name: "StructuredOutput", parameters: grounding.schema },
    };
    upstream.mockResolvedValueOnce(
      response({ id: "call_json_1", name: "StructuredOutput", args: payload }),
    );
    const second = await post({
      ...request(),
      tools: [...request().tools, serializer],
    });
    expect(second.status).toBe(200);
    await second.text();
    const checked = validateGenerationOutput(
      grounding.resolve(JSON.stringify(payload)),
      f.claim.snapshot,
    );
    expect(checked).toMatchObject({
      schemaVersion: 1,
      citations: [{ quote: f.body, start: 0, end: f.body.length }],
    });
    const third = await post();
    expect(third.status).toBe(503);
    expect(await third.text()).toContain("letta_structured_output_closed");
    const calls = await f.db.query<{
      status: string;
      total_tokens: string | number;
    }>("SELECT status,total_tokens FROM study_ai_calls");
    expect(calls).toHaveLength(2);
    expect(
      calls.every(
        (c) => c.status === "reported" && Number(c.total_tokens) === 120,
      ),
    ).toBe(true);
    expect(await f.execution.usage(f.claim.attemptId)).toMatchObject({
      state: "reported",
      totalTokens: 240,
    });
    expect(
      await f.db.query("SELECT id FROM study_letta_events WHERE kind='tool'"),
    ).toHaveLength(2);
    const [_url, init] = upstream.mock.calls[0]!,
      sent = JSON.parse(String(init?.body));
    expect(sent).toMatchObject({
      model: f.config.model,
      enable_search: false,
      enable_thinking: false,
      max_tokens: 4096,
    });
    expect(JSON.stringify(sent)).not.toContain(key);
  });
  it("refuses unknown tool batches and duplicate IDs before callbacks, while retaining actual supplier usage", async () => {
    upstream.mockResolvedValueOnce(
      response({
        id: "call_forbidden",
        name: "shell",
        args: { command: "cat /etc/passwd" },
      }),
    );
    const forbidden = await post();
    expect(forbidden.status).toBe(503);
    expect(await forbidden.text()).not.toContain("/etc/passwd");
    expect(
      await f.db.query("SELECT id FROM study_letta_events WHERE kind='tool'"),
    ).toHaveLength(0);
    for (let i = 0; i < 2; i++) {
      upstream.mockResolvedValueOnce(
        response({ id: "call_same", name: "study_profile", args: {} }),
      );
      const r = await post();
      expect(r.status).toBe(i === 0 ? 200 : 503);
      await r.text();
    }
    expect(await f.execution.usage(f.claim.attemptId)).toMatchObject({
      state: "reported",
      totalTokens: 360,
    });
    expect(
      await f.db.query("SELECT id FROM study_letta_events WHERE kind='tool'"),
    ).toHaveLength(1);
  });
  it("enforces six model calls across concurrent requests and controller instances", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const r = await post();
        await r.text();
        return r.status;
      }),
    );
    expect(results.filter((x) => x === 200)).toHaveLength(6);
    expect(upstream).toHaveBeenCalledTimes(6);
    expect(await f.db.query("SELECT id FROM study_ai_calls")).toHaveLength(6);
    expect(await f.execution.usage(f.claim.attemptId)).toMatchObject({
      state: "reported",
      totalTokens: 720,
    });
  });
  it("does not let an old runtime inherit a replacement worker lease", async () => {
    await f.db.query(
      "UPDATE study_generation_attempts SET lease_token=$2 WHERE id=$1",
      [f.claim.attemptId, randomUUID()],
    );
    const r = await post();
    expect(r.status).toBe(503);
    await r.text();
    expect(upstream).not.toHaveBeenCalled();
  });
  it("aborts an in-flight request when authorization is revoked and conservatively retains unknown usage", async () => {
    let started!: () => void;
    const sending = new Promise<void>((r) => {
      started = r;
    });
    upstream.mockImplementationOnce(async (_url, init) => {
      started();
      return new Promise<Response>((_r, reject) => {
        init!.signal!.addEventListener(
          "abort",
          () => reject(Error("secret upstream stack")),
          { once: true },
        );
      });
    });
    const pending = post();
    await sending;
    await f.store.cancel(f.user, f.set, f.claim.jobId);
    const r = await pending;
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("secret");
    const [row] = await f.db.query<{
      status: string;
      accounted_tokens: string | number;
    }>("SELECT status,accounted_tokens FROM study_ai_calls");
    expect(row!.status).toBe("unknown");
    expect(Number(row!.accounted_tokens)).toBeGreaterThan(0);
    expect(await f.execution.usage(f.claim.attemptId)).toMatchObject({
      state: "unknown",
      totalTokens: null,
    });
  });
  it("does not invoke a read callback that lacks a gateway ticket", async () => {
    await f.execution.claimForToken(f.token);
    expect(
      await f.tools.invoke("call_unissued", "study_profile", {}),
    ).toMatchObject({ ok: false, error: { code: "tool_not_allowed" } });
  });
  it("refunds a proved pre-transport cancellation instead of recording unknown supplier spending", async () => {
    vi.spyOn(f.ledger, "markSending").mockImplementationOnce(async () => {
      await f.store.cancel(f.user, f.set, f.claim.jobId);
      throw new GenerationError(
        "job_conflict",
        "synthetic pre-transport boundary",
      );
    });
    const r = await post();
    expect(r.status).toBe(503);
    await r.text();
    expect(upstream).not.toHaveBeenCalled();
    const [row] = await f.db.query<{
      status: string;
      accounted_calls: number;
      accounted_tokens: string | number;
    }>("SELECT status,accounted_calls,accounted_tokens FROM study_ai_calls");
    expect(row!.status).toBe("not_sent");
    expect(row!.accounted_calls).toBe(0);
    expect(Number(row!.accounted_tokens)).toBe(0);
  });
});
it("assembles split OpenAI tool frames and rejects incomplete, malformed or excessive batches safely", () => {
  const wire =
    [
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "study_", arguments: '{"source' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: null,
                  type: null,
                  function: { name: "material", arguments: 'Ids":["s1"]}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      },
    ]
      .map((v) => "data: " + JSON.stringify(v))
      .join("\n") + "\ndata: [DONE]\n";
  expect(decodeModelWire(wire, true)).toMatchObject({
    valid: true,
    usage: { totalTokens: 3 },
    calls: [
      {
        id: "call_1",
        name: "study_material",
        arguments: '{"sourceIds":["s1"]}',
      },
    ],
  });
  expect(decodeModelWire(wire.replace("data: [DONE]", ""), true).valid).toBe(
    false,
  );
  expect(
    decodeModelWire(
      JSON.stringify({ choices: [{ message: { tool_calls: [null] } }] }),
      false,
    ).valid,
  ).toBe(false);
});
