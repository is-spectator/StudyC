import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";
import { GenerationCallLedger } from "../generation/call-ledger.js";
import {
  generationUsageFromResponse,
  MAX_PROVIDER_RESPONSE_BYTES,
  validateProviderConfig,
} from "../generation/provider.js";
import {
  GenerationError,
  UNKNOWN_USAGE,
  type ClaimedGeneration,
  type GenerationUsage,
} from "../generation/types.js";
import { LettaExecutionStore, LettaExecutionError } from "./execution-store.js";
import { lettaOutputContract } from "./output-contract.js";
import { authorizeScopedExecution as authorizeLettaExecution, scopedToolGateway, parseScopedToolArguments } from "./scoped-execution.js";
import { isTeachingClaim } from "./teaching-tools.js";
import { teachingToolData, validateTeachingSnapshot } from "../teaching/agent-contracts.js";
import {
  LETTA_TOOL_LIMITS,
} from "./tools.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const record = (x: unknown): x is Record<string, any> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const canonical = (x: unknown): string =>
  JSON.stringify(
    Array.isArray(x)
      ? x.map((v) => JSON.parse(canonical(v)))
      : record(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, JSON.parse(canonical(x[k]))]),
          )
        : x,
  );
const fail = (code = "letta_gateway_rejected") => new LettaExecutionError(code);
type ToolCall = { id: string; name: string; arguments: string };
/** Decode complete upstream data only. No tool is dispatched before this batch
 * has been authorized and charged against the shared turn tool budget. */
export function decodeModelWire(wire: string, stream: boolean) {
  let valid = true,
    usage: GenerationUsage = { ...UNKNOWN_USAGE };
  const items: Record<string, any>[] = [];
  for (const line of stream
    ? wire
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
    : [wire]) {
    if (line === "[DONE]") continue;
    try {
      const value = JSON.parse(line);
      if (!record(value)) throw Error();
      items.push(value);
      const reported = generationUsageFromResponse(value, null);
      if (reported.state === "reported") usage = reported;
    } catch {
      valid = false;
    }
  }
  if (!items.length || (stream && !/^data:\s*\[DONE\]\s*$/m.test(wire)))
    valid = false;
  const byIndex = new Map<number, ToolCall>();
  for (const item of items) {
    if (item.error) {
      valid = false;
      continue;
    }
    if (
      item.choices !== undefined &&
      (!Array.isArray(item.choices) || item.choices.length > 1)
    ) {
      valid = false;
      continue;
    }
    for (const choice of item.choices ?? []) {
      if (
        !record(choice) ||
        (choice.index !== undefined && choice.index !== 0)
      ) {
        valid = false;
        continue;
      }
      const message = stream ? choice.delta : choice.message;
      if (!record(message)) continue;
      if (message.function_call) {
        valid = false;
        continue;
      }
      if (
        message.tool_calls !== undefined &&
        !Array.isArray(message.tool_calls)
      ) {
        valid = false;
        continue;
      }
      for (const [position, part] of (message.tool_calls ?? []).entries()) {
        if (!record(part)) {
          valid = false;
          continue;
        }
        const index = stream ? part.index : position;
        if (
          !record(part) ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= LETTA_TOOL_LIMITS.calls ||
          (part.type != null && part.type !== "function")
        ) {
          valid = false;
          continue;
        }
        const call = byIndex.get(index) ?? { id: "", name: "", arguments: "" };
        if (part.id != null && part.id !== "") {
          if (typeof part.id !== "string" || (call.id && call.id !== part.id))
            valid = false;
          else call.id = part.id;
        }
        if (record(part.function)) {
          if (
            typeof part.function.name === "string" &&
            part.function.name !== call.name
          )
            call.name += part.function.name;
          if (typeof part.function.arguments === "string")
            call.arguments += part.function.arguments;
        }
        if (call.arguments.length > 65536 || call.name.length > 64)
          valid = false;
        byIndex.set(index, call);
      }
    }
  }
  const calls = [...byIndex.values()];
  if (
    calls.some((c) => !c.name || !/^[A-Za-z0-9._:-]{1,128}$/.test(c.id)) ||
    new Set(calls.map((c) => c.id)).size !== calls.length
  )
    valid = false;
  return { valid, usage, calls };
}
async function responseBytes(response: Response, signal: AbortSignal) {
  const chunks: Uint8Array[] = [],
    reader = response.body?.getReader();
  let length = 0;
  if (!reader) throw fail("letta_gateway_empty_response");
  try {
    while (true) {
      if (signal.aborted) throw fail("letta_gateway_aborted");
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_PROVIDER_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw fail("letta_gateway_response_limit");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
export class LettaInferenceGateway {
  #key: string;
  #transport: typeof fetch;
  #requests = new Set<AbortController>();
  private execution: LettaExecutionStore;
  constructor(
    private db: Db,
    private ledger: GenerationCallLedger,
    apiKey: string,
    transport: typeof fetch = fetch,
  ) {
    if (!/^[\x21-\x7e]{16,4096}$/.test(apiKey))
      throw Error("Invalid private model credential");
    this.#key = apiKey;
    this.#transport = transport;
    this.execution = new LettaExecutionStore(db);
  }
  abortOutstanding() {
    for (const request of this.#requests) request.abort();
  }
  private async reserveTools(
    claim: ClaimedGeneration,
    submission: string,
    calls: ToolCall[],
  ) {
    await this.db.tx(async (q) => {
      await authorizeLettaExecution(q, claim, submission);
      const [used] = await q.query<{ n: string }>(
        "SELECT count(*) AS n FROM study_letta_events WHERE submission_id=$1 AND kind='tool'",
        [submission],
      );
      if (Number(used?.n ?? 0) + calls.length > LETTA_TOOL_LIMITS.calls)
        throw fail("letta_tool_limit");
      for (const call of calls) {
        let args: unknown;
        try {
          args = JSON.parse(call.arguments);
          if (call.name !== "StructuredOutput") {
            args = parseScopedToolArguments(claim, call.name, args);
            if (isTeachingClaim(claim)) teachingToolData(validateTeachingSnapshot(claim.snapshot.teaching), call.name, args);
            if (
              call.name === "study_material" &&
              (args as { sourceIds: string[] }).sourceIds.some(
                (id) => !claim.snapshot.sources.some((s) => s.sourceId === id),
              )
            )
              throw Error();
          } else if (isTeachingClaim(claim)) lettaOutputContract(claim).resolve(JSON.stringify(args));
        } catch {
          throw fail("letta_tool_rejected");
        }
        if (
          ![...scopedToolGateway(this.db, claim, submission).definitions().map((definition) => definition.name), "StructuredOutput"].includes(call.name)
        )
          throw fail("letta_tool_rejected");
        if (
          (
            await q.query(
              "SELECT id FROM study_letta_events WHERE submission_id=$1 AND event_key=$2",
              [submission, "tool:" + call.id],
            )
          ).length
        )
          throw fail("letta_tool_duplicate");
        await q.query(
          "INSERT INTO study_letta_events(submission_id,user_id,event_key,kind,checkpoint) VALUES($1,$2,$3,'tool',$4)",
          [
            submission,
            claim.userId,
            "tool:" + call.id,
            JSON.stringify({
              state: "authorized",
              name: call.name,
              argumentsSha256: hash(JSON.stringify(args)),
              responseBytes: 0,
            }),
          ],
        );
      }
    }, "studyc:generations");
  }
  private requestBody(raw: unknown, claim: ClaimedGeneration) {
    const c = claim.providerConfig;
    validateProviderConfig(c);
    if (
      c.provider !== "bailian" ||
      c.execution !== "letta" ||
      !record(raw) ||
      raw.model !== c.model ||
      typeof raw.stream !== "boolean" ||
      !Array.isArray(raw.messages) ||
      raw.messages.length < 1 ||
      raw.messages.length > 150
    )
      throw fail();
    const grounding = lettaOutputContract(claim);
    const definitions = scopedToolGateway(
      this.db,
      claim,
      randomUUID(),
    ).definitions();
    if (
      raw.tools !== undefined &&
      (!Array.isArray(raw.tools) || raw.tools.length > (isTeachingClaim(claim) ? 4 : 3))
    )
      throw fail();
    const names = new Set<string>();
    for (const tool of raw.tools ?? []) {
      if (
        !record(tool) ||
        tool.type !== "function" ||
        !record(tool.function) ||
        names.has(tool.function.name)
      )
        throw fail();
      names.add(tool.function.name);
      const expected =
        tool.function.name === "StructuredOutput"
          ? grounding.schema
          : definitions.find((d) => d.name === tool.function.name)?.inputSchema;
      if (
        !expected ||
        canonical(tool.function.parameters) !== canonical(expected)
      )
        throw fail("letta_tool_schema_rejected");
    }
    if (isTeachingClaim(claim) && (names.size !== definitions.length + 1
      || !names.has("StructuredOutput") || definitions.some((definition) => !names.has(definition.name)))) throw fail("letta_tool_schema_rejected");
    // Copy only supported transport fields. Model/endpoint, search, thinking and
    // output bounds are fixed by StudyC, never accepted from the runtime.
    return {
      model: c.model,
      messages: raw.messages,
      stream: raw.stream,
      tools: raw.tools,
      ...(raw.tool_choice !== undefined
        ? { tool_choice: raw.tool_choice }
        : {}),
      ...(raw.response_format !== undefined
        ? { response_format: raw.response_format }
        : {}),
      temperature: 0.1,
      max_tokens: c.maxOutputTokens,
      enable_thinking: false,
      enable_search: false,
      ...(raw.stream ? { stream_options: { include_usage: true } } : {}),
      parallel_tool_calls: false,
    };
  }
  async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const reply = (status: number, code: string) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ error: { message: code, code } }));
    };
    if (
      req.headers.origin ||
      !["/v1/models", "/v1/chat/completions"].includes(req.url ?? "")
    ) {
      reply(403, "letta_gateway_forbidden");
      return;
    }
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
      req.headers.authorization ?? "",
    )?.[1];
    if (!token) {
      reply(403, "letta_gateway_forbidden");
      return;
    }
    let callId: string | undefined,
      sentToVendor = false,
      claim: ClaimedGeneration | undefined,
      usage: GenerationUsage = { ...UNKNOWN_USAGE },
      timer: ReturnType<typeof setInterval> | undefined;
    const controller = new AbortController();
    this.#requests.add(controller);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once("close", onClose);
    try {
      if (req.method === "GET" && req.url === "/v1/models") {
        if (!(await this.execution.catalogAllowed(token))) throw fail();
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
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
      if (req.method !== "POST" || req.url !== "/v1/chat/completions")
        throw fail();
      const bound = await this.execution.claimForToken(token);
      claim = bound.claim;
      const remaining =
        new Date(String(bound.submission.checkpoint.deadline)).getTime() -
        Date.now();
      if (!Number.isFinite(remaining) || remaining <= 0)
        throw fail("letta_turn_timeout");
      const timeout = AbortSignal.timeout(Math.min(45000, remaining));
      const signal = AbortSignal.any([controller.signal, timeout]);
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const part of req) {
        bytes += part.length;
        if (bytes > 131072 || signal.aborted)
          throw fail("letta_gateway_request_limit");
        chunks.push(part);
      }
      const body = this.requestBody(
          JSON.parse(Buffer.concat(chunks).toString("utf8")),
          claim,
        ),
        wire = JSON.stringify(body);
      const reservation = await this.ledger.reserve(claim, {
        stageKey: "letta:" + randomUUID(),
        purpose:
          claim.snapshot.promptVersion === "study-outline-v1"
            ? "outline"
            : "answer",
        requestDigest: hash(wire),
        inputLimit: Buffer.byteLength(wire),
        outputLimit: claim.providerConfig.maxOutputTokens,
      });
      if (reservation.replayed) throw fail("letta_call_replay_rejected");
      callId = reservation.call.id;
      if (signal.aborted) {
        await this.ledger.settle(claim, callId, {
          ...UNKNOWN_USAGE,
          state: "not_sent",
        });
        callId = undefined;
        throw fail("letta_gateway_aborted");
      }
      await this.ledger.markSending(claim, callId);
      let checking = false;
      timer = setInterval(() => {
        if (checking) return;
        checking = true;
        void this.execution
          .claimForToken(token, { allowClosed: true })
          .catch(() => controller.abort())
          .finally(() => {
            checking = false;
          });
      }, 500);
      sentToVendor = true;
      const upstream = await this.#transport(
        claim.providerConfig.baseUrl + "/chat/completions",
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: "Bearer " + this.#key,
            "content-type": "application/json",
          },
          body: wire,
          signal,
        },
      );
      const buffer = await responseBytes(upstream, signal),
        decoded = decodeModelWire(buffer.toString("utf8"), body.stream);
      usage = decoded.usage;
      if (!upstream.ok)
        throw fail(
          upstream.status === 429
            ? "provider_rate_limited"
            : upstream.status === 401 || upstream.status === 403
              ? "provider_auth"
              : "provider_unavailable",
        );
      if (!decoded.valid) throw fail("letta_gateway_response_invalid");
      const allowed = new Set(
        (body.tools ?? []).map((t: Record<string, any>) => t.function.name),
      );
      if (decoded.calls.some((c) => !allowed.has(c.name)))
        throw fail("letta_tool_rejected");
      await this.reserveTools(claim, bound.submission.id, decoded.calls);
      await this.ledger.settle(claim, callId, usage);
      callId = undefined;
      if (signal.aborted) throw fail("letta_gateway_aborted");
      res.writeHead(200, {
        "content-type": body.stream ? "text/event-stream" : "application/json",
        "cache-control": "no-store",
      });
      res.end(buffer);
    } catch (error) {
      if (callId && claim)
        await this.ledger
          .settle(
            claim,
            callId,
            sentToVendor ? usage : { ...UNKNOWN_USAGE, state: "not_sent" },
            { confirmedNotSent: !sentToVendor },
          )
          .catch(() => {});
      reply(
        error instanceof LettaExecutionError &&
          error.code === "provider_rate_limited"
          ? 429
          : 503,
        error instanceof GenerationError && error.code === "quota_exceeded"
          ? "letta_budget_exceeded"
          : error instanceof LettaExecutionError
            ? error.code
            : "letta_gateway_unavailable",
      );
    } finally {
      clearInterval(timer);
      this.#requests.delete(controller);
      res.removeListener("close", onClose);
    }
  }
}
export async function startLettaInferenceGateway(
  gateway: LettaInferenceGateway,
  { port = 18981, host = "0.0.0.0" } = {},
) {
  const server = http.createServer(
    { headersTimeout: 5000, requestTimeout: 5000 },
    (req, res) => {
      void gateway.handle(req, res);
    },
  );
  server.maxConnections = 32;
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(port, host, done);
  });
  return {
    port: (server.address() as { port: number }).port,
    async close() {
      gateway.abortOutstanding();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
