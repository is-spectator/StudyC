import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db, Transaction } from "../db/db.js";
import type { ClaimedGeneration } from "../generation/types.js";
import {
  validateTeachingSnapshot,
  teachingToolDefinitions,
  parseTeachingToolArguments,
  teachingToolData,
} from "../teaching/agent-contracts.js";
import { assertCurrentTeachingInTransaction } from "./teaching-mappings.js";
import { LETTA_TOOL_LIMITS, LettaToolError, type LettaToolReply } from "./tools.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const isTeachingClaim = (claim: Pick<ClaimedGeneration, "snapshot" | "providerConfig">) =>
  claim.snapshot.promptVersion === "lesson-turn-v1"
  && claim.providerConfig.provider === "bailian"
  && claim.providerConfig.execution === "letta"
  && claim.providerConfig.protocolVersion === "letta-teaching-v1";

export async function authorizeTeachingExecution(q: Transaction, claim: ClaimedGeneration, submissionId: string, now = new Date()): Promise<void> {
  if (!isTeachingClaim(claim)) throw new LettaToolError("tool_context_revoked");
  try {
    validateTeachingSnapshot(claim.snapshot.teaching);
    await assertCurrentTeachingInTransaction(q, claim, submissionId, now);
  } catch {
    throw new LettaToolError("tool_context_revoked");
  }
}

/** Current frozen teaching reads only. There is no profile/QA-tool fallback. */
export class TeachingToolGateway {
  #claim: ClaimedGeneration;
  constructor(private db: Db, claim: ClaimedGeneration, private submissionId: string, private now = () => new Date(), private requireTicket = false) {
    this.#claim = structuredClone(claim);
    z.uuid().parse(submissionId);
    if (!isTeachingClaim(claim)) throw new LettaToolError("tool_context_revoked");
    validateTeachingSnapshot(claim.snapshot.teaching);
  }
  definitions() { return teachingToolDefinitions(validateTeachingSnapshot(this.#claim.snapshot.teaching)); }
  async invoke(eventId: string, name: string, args: unknown, signal?: AbortSignal): Promise<LettaToolReply> {
    if (signal?.aborted) return { ok: false, error: { code: "tool_cancelled" } };
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(eventId)) return { ok: false, error: { code: "tool_arguments_invalid" } };
    if (!this.definitions().some((definition) => definition.name === name)) return { ok: false, error: { code: "tool_not_allowed" } };
    let parsed: ReturnType<typeof parseTeachingToolArguments>;
    try { parsed = parseTeachingToolArguments(name, args); } catch { return { ok: false, error: { code: "tool_arguments_invalid" } }; }
    let expired = false, timer: ReturnType<typeof setTimeout> | undefined, abort = () => {};
    const check = () => {
      if (expired) throw new LettaToolError("tool_timeout");
      if (signal?.aborted) throw new LettaToolError("tool_cancelled");
    };
    try {
      const operation = this.db.tx(async (q) => {
        check();
        await authorizeTeachingExecution(q, this.#claim, this.submissionId, this.now());
        const [ticket] = await q.query<{ checkpoint: { state?: string; name?: string; argumentsSha256?: string } }>(
          "SELECT checkpoint FROM study_letta_events WHERE submission_id=$1 AND event_key=$2", [this.submissionId, "tool:" + eventId],
        );
        if (ticket && (ticket.checkpoint.state !== "authorized" || ticket.checkpoint.name !== name || ticket.checkpoint.argumentsSha256 !== hash(JSON.stringify(parsed)))) throw new LettaToolError("tool_duplicate");
        if (this.requireTicket && !ticket) throw new LettaToolError("tool_not_allowed");
        if (ticket && (await q.query("SELECT id FROM study_letta_events WHERE submission_id=$1 AND event_key=$2", [this.submissionId, "tool-result:" + eventId])).length) throw new LettaToolError("tool_duplicate");
        const events = await q.query<{ kind: string; checkpoint: { responseBytes?: number } }>(
          "SELECT kind,checkpoint FROM study_letta_events WHERE submission_id=$1 AND kind IN ('tool','progress')", [this.submissionId],
        );
        if (!ticket && events.filter((event) => event.kind === "tool").length >= LETTA_TOOL_LIMITS.calls) throw new LettaToolError("tool_limit");
        let data: unknown;
        try { data = teachingToolData(validateTeachingSnapshot(this.#claim.snapshot.teaching), name, parsed); }
        catch { throw new LettaToolError("tool_scope_denied"); }
        const json = JSON.stringify(data), bytes = Buffer.byteLength(json);
        if (bytes > LETTA_TOOL_LIMITS.responseBytes || bytes + events.reduce((sum, event) => sum + Number(event.checkpoint.responseBytes ?? 0), 0) > LETTA_TOOL_LIMITS.totalResponseBytes) throw new LettaToolError("tool_response_limit");
        check();
        await q.query("INSERT INTO study_letta_events(submission_id,user_id,event_key,kind,checkpoint) VALUES($1,$2,$3,$5,$4)", [
          this.submissionId, this.#claim.userId, (ticket ? "tool-result:" : "tool:") + eventId,
          JSON.stringify({ name, argumentsSha256: hash(JSON.stringify(parsed)), responseSha256: hash(json), responseBytes: bytes }), ticket ? "progress" : "tool",
        ]);
        check();
        return { ok: true as const, data };
      }, "studyc:generations");
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { expired = true; reject(new LettaToolError("tool_timeout")); }, LETTA_TOOL_LIMITS.timeoutMs);
        abort = () => reject(new LettaToolError("tool_cancelled"));
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
      return await Promise.race([operation, deadline]);
    } catch (error) {
      return { ok: false, error: { code: error instanceof LettaToolError ? error.code : "tool_unavailable" } };
    } finally {
      clearTimeout(timer); signal?.removeEventListener("abort", abort);
    }
  }
}
