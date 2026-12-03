import test from "node:test";
import assert from "node:assert/strict";
import { AuthApiError, authApi } from "../auth/api.ts";
import {
  activeChatJob,
  chatStatusText,
  followChatEvents,
} from "./chat/state.ts";
test("unconfirmed external work remains active after the business attempt is terminal", () => {
  const job = {
    status: "cancelled",
    attempts: [{ status: "cancelled" }],
    execution: {
      phase: "recovering",
      blocksNewWork: true,
      contextMode: "clean_start",
    },
  };
  assert.equal(activeChatJob(job), true);
  assert.match(chatStatusText(job), /核对/);
  assert.equal(
    activeChatJob({
      ...job,
      execution: { ...job.execution, phase: "stopped", blocksNewWork: false },
    }),
    false,
  );
  assert.match(
    chatStatusText({
      status: "running",
      attempts: [],
      execution: {
        phase: "starting",
        blocksNewWork: true,
        contextMode: "clean_start",
      },
    }),
    /准备/,
  );
});
test("a 65-second rotation and a network EOF resume with GETs only and stop at the durable done event", async () => {
  const controller = new AbortController(),
    requests = [],
    events = [];
  let index = 0;
  await followChatEvents(
    async (path, options) => {
      requests.push({
        path,
        method: options.method ?? "GET",
        body: options.body,
      });
      index++;
      if (index === 1) {
        options.onEvent({ event: "reconnect", data: {} });
        return;
      }
      if (index === 2)
        throw new AuthApiError("connection_lost", "synthetic disconnect");
      options.onEvent({ event: "job", data: { job: { status: "succeeded" } } });
      options.onEvent({ event: "done", data: { jobId: "job-one" } });
    },
    "/v1/study/sets/one/chat/threads/t/messages/m/events?after=0",
    {
      signal: controller.signal,
      retryMs: 0,
      onEvent: (event) => events.push(event),
    },
  );
  assert.equal(requests.length, 3);
  assert(requests.every((r) => r.method === "GET" && r.body === undefined));
  assert.equal(new Set(requests.map((r) => r.path)).size, 1);
  assert.deepEqual(
    events.map((e) => e.event),
    ["reconnect", "job", "done"],
  );
});
test("auth/account failures stop reconnection; leaving the page aborts only the event GET", async () => {
  let calls = 0;
  await assert.rejects(
    followChatEvents(
      async () => {
        calls++;
        throw new AuthApiError("connection_lost", "unauthorized", 401);
      },
      "/v1/study/events",
      { signal: new AbortController().signal, retryMs: 0, onEvent() {} },
    ),
  );
  assert.equal(calls, 1);
  const abort = new AbortController();
  calls = 0;
  const pending = followChatEvents(
    async (_path, options) => {
      calls++;
      options.onEvent({ event: "reconnect", data: {} });
      queueMicrotask(() => abort.abort());
    },
    "/v1/study/events",
    { signal: abort.signal, retryMs: 1000, onEvent() {} },
  );
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.equal(calls, 1);
});
test("transport recognizes the explicit rotation control event without reporting a false failure", async () => {
  const events = [];
  let closed = false;
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode("event: reconnect\ndata: {}\n\n"));
    },
    cancel() {
      closed = true;
    },
  });
  await authApi(
    "/v1/study/test/events",
    { onEvent: (e) => events.push(e) },
    async () =>
      new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      }),
  );
  assert.deepEqual(events, [{ event: "reconnect", data: {} }]);
  assert(closed);
});
