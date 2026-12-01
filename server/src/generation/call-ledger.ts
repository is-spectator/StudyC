import {requireCurrentMemoryContext} from '../letta/memory-records.js';
import { createHash } from "node:crypto";
import type { Db, Transaction } from "../db/db.js";
import { requireActiveUser } from "../services/identity.js";
import { requireVisibleSet } from "../services/set-visibility.js";
import { validateProviderConfig } from "./provider.js";
import {
  GenerationError,
  NOT_SENT_USAGE,
  UNKNOWN_USAGE,
  type ClaimedGeneration,
  type GenerationProvider,
  type GenerationUsage,
} from "./types.js";

const lock = "studyc:generations";
const priceVersion = "bailian-qwen3.7-plus-beijing-2026-12-01";
// The reservation admits only the first input tier. If a supplier reports an
// unexpectedly larger request, account at its tier rather than understating it.
const estimateCnyMicros = (input: number, output: number) =>
  input > 256_000 ? input * 6 + output * 24 : input * 2 + output * 8;
type Purpose =
  | "answer"
  | "outline"
  | "compaction"
  | "memory"
  | "chapter_summary";
export interface CallBudgetPolicy {
  userCalls: number;
  globalCalls: number;
  userTokens: number;
  globalTokens: number;
  userCnyMicros: number;
  globalCnyMicros: number;
}
export const DEFAULT_CALL_BUDGET: CallBudgetPolicy = {
  userCalls: 60,
  globalCalls: 600,
  userTokens: 100_000,
  globalTokens: 1_000_000,
  userCnyMicros: 1_000_000,
  globalCnyMicros: 10_000_000,
};
type CallRow = {
  id: string;
  job_id: string;
  attempt_id: string;
  user_id: string;
  study_set_id: string;
  stage_key: string;
  request_sha256: string;
  purpose: Purpose;
  provider: "openrouter" | "bailian";
  model: string;
  price_version: string | null;
  currency: "CNY" | null;
  status: "reserved" | "sending" | "reported" | "unknown" | "not_sent";
  budget_day: string;
  reserved_tokens: number | string;
  reserved_cny_micros: number | string;
  accounted_tokens: number | string;
  accounted_cny_micros: number | string;
  accounted_calls: number;
  input_tokens: number | string | null;
  output_tokens: number | string | null;
  total_tokens: number | string | null;
  reported_cost_credits: string | null;
  provider_request_id: string | null;
};
const conflict = () =>
  new GenerationError("job_conflict", "模型调用状态需要核对，未重复发送。");
const quota = () =>
  new GenerationError(
    "quota_exceeded",
    "模型调用次数、Token 或费用预算已达上限。",
  );
const integer = (x: unknown): x is number =>
  Number.isSafeInteger(x) && Number(x) >= 0 && Number(x) <= 2147483647;
function validUsage(u: GenerationUsage): GenerationUsage {
  if (u?.state === "not_sent") return { ...NOT_SENT_USAGE };
  const input = integer(u?.inputTokens) ? u.inputTokens : null,
    output = integer(u?.outputTokens) ? u.outputTokens : null,
    total = integer(u?.totalTokens) ? u.totalTokens : null;
  return {
    state:
      u?.state === "reported" &&
      input !== null &&
      output !== null &&
      total === input + output
        ? "reported"
        : "unknown",
    inputTokens: input,
    outputTokens: output,
    totalTokens: total,
    costCredits:
      typeof u?.costCredits === "string" &&
      /^(?:\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(u.costCredits) &&
      Number.isFinite(Number(u.costCredits))
        ? u.costCredits
        : null,
    providerRequestId:
      typeof u?.providerRequestId === "string" &&
      /^[A-Za-z0-9:._/-]{1,256}$/.test(u.providerRequestId)
        ? u.providerRequestId
        : null,
  };
}

export function callBudgetFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): CallBudgetPolicy {
  const result = { ...DEFAULT_CALL_BUDGET };
  const fields: Record<keyof CallBudgetPolicy, string> = {
    userCalls: "STUDYC_AI_USER_DAILY_MODEL_CALLS",
    globalCalls: "STUDYC_AI_GLOBAL_DAILY_MODEL_CALLS",
    userTokens: "STUDYC_AI_USER_DAILY_TOKENS",
    globalTokens: "STUDYC_AI_GLOBAL_DAILY_TOKENS",
    userCnyMicros: "STUDYC_AI_USER_DAILY_CNY_MICROS",
    globalCnyMicros: "STUDYC_AI_GLOBAL_DAILY_CNY_MICROS",
  };
  for (const [key, name] of Object.entries(fields)) {
    const value = env[name];
    if (value === undefined) continue;
    if (
      !/^[1-9]\d*$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) > 1e12
    )
      throw new Error("Invalid AI call budget");
    result[key as keyof CallBudgetPolicy] = Number(value);
  }
  if (
    result.userCalls > result.globalCalls ||
    result.userTokens > result.globalTokens ||
    result.userCnyMicros > result.globalCnyMicros
  )
    throw new Error("Invalid AI call budget");
  return result;
}

/** All amounts in integer millionths of CNY are estimates at a frozen price,
 * never a claim that a supplier reported a per-request invoice. */
export class GenerationCallLedger {
  constructor(
    private db: Db,
    private policy: CallBudgetPolicy = DEFAULT_CALL_BUDGET,
    private now = () => new Date(),
  ) {
    if (
      Object.values(policy).some((x) => !Number.isSafeInteger(x) || x <= 0) ||
      policy.userCalls > policy.globalCalls ||
      policy.userTokens > policy.globalTokens ||
      policy.userCnyMicros > policy.globalCnyMicros
    )
      throw new Error("Invalid AI call budget");
    this.policy = { ...policy };
  }
  private async fence(q: Transaction, claim: ClaimedGeneration) {
    await requireVisibleSet(q, claim.userId, claim.studySetId);
    await requireCurrentMemoryContext(q,claim.userId,claim.jobId);
    const rows = await q.query(
      `SELECT a.id FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=$1 AND a.job_id=$2 AND a.user_id=$3 AND j.study_set_id=$4 AND a.lease_token=$5 AND a.status='running' AND j.status='running' AND j.current_attempt_id=a.id AND a.lease_expires_at>$6 AND j.provider_config=$7::jsonb`,
      [
        claim.attemptId,
        claim.jobId,
        claim.userId,
        claim.studySetId,
        claim.leaseToken,
        this.now().toISOString(),
        JSON.stringify(claim.providerConfig),
      ],
    );
    if (!rows.length) throw conflict();
    if(claim.providerConfig.provider==='bailian' && claim.providerConfig.execution==='letta') {
      const active=await q.query(`SELECT s.id FROM study_letta_submissions s JOIN study_generation_attempts a ON a.id=s.attempt_id
        JOIN study_memory_epochs e ON e.user_id=s.user_id AND e.epoch=s.epoch
        JOIN study_letta_runtimes r ON r.id=s.runtime_id
        JOIN study_letta_gateway_grants g ON g.runtime_id=s.runtime_id AND g.submission_id=s.id
        WHERE s.attempt_id=$1 AND s.user_id=$2 AND s.status IN ('accepted','running')
        AND e.state='active' AND r.status='ready' AND g.status='active' AND a.lease_expires_at>clock_timestamp()
        AND NOT EXISTS(SELECT 1 FROM study_letta_events t WHERE t.submission_id=s.id AND t.kind='tool' AND t.checkpoint->>'name'='StructuredOutput')`,[claim.attemptId,claim.userId]);
      if(!active.length)throw conflict();
    }
  }
  async reserve(
    claim: ClaimedGeneration,
    input: {
      stageKey: string;
      purpose: Purpose;
      requestDigest: string;
      inputLimit: number;
      outputLimit: number;
    },
  ) {
    validateProviderConfig(claim.providerConfig);
    if (
      !/^[a-zA-Z0-9:._/-]{1,160}$/.test(input.stageKey) ||
      ![
        "answer",
        "outline",
        "compaction",
        "memory",
        "chapter_summary",
      ].includes(input.purpose) ||
      !/^[a-f0-9]{64}$/.test(input.requestDigest) ||
      !integer(input.inputLimit) ||
      !integer(input.outputLimit) ||
      input.inputLimit < 1 ||
      input.outputLimit < 1
    )
      throw new GenerationError("invalid_input", "模型调用预算无效。");
    if (
      claim.providerConfig.provider === "bailian" &&
      input.inputLimit > 256_000
    )
      throw quota();
    return this.db.tx(async (q) => {
      await this.fence(q, claim);
      const [old] = await q.query<CallRow>(
        "SELECT *,budget_day::text AS budget_day FROM study_ai_calls WHERE attempt_id=$1 AND stage_key=$2",
        [claim.attemptId, input.stageKey],
      );
      if (old) {
        if (old.request_sha256 !== input.requestDigest)
          throw new GenerationError(
            "idempotency_conflict",
            "同一次模型调用的输入已变化。",
          );
        return { call: old, replayed: true };
      }
      if(claim.providerConfig.provider==='bailian' && claim.providerConfig.execution==='letta') {
        const [used]=await q.query<{n:string}>('SELECT count(*) AS n FROM study_ai_calls WHERE attempt_id=$1',[claim.attemptId]);
        if(Number(used?.n??0)>=claim.providerConfig.maxModelCalls)throw quota();
      }
      const day = this.now().toISOString().slice(0, 10),
        tokens = input.inputLimit + input.outputLimit,
        cny =
          claim.providerConfig.provider === "bailian"
            ? input.inputLimit * 2 + input.outputLimit * 8
            : 0;
      const [user] = await q.query<{
        calls: string;
        tokens: string;
        cny: string;
      }>(
        "SELECT coalesce(sum(accounted_calls),0) AS calls,coalesce(sum(accounted_tokens),0) AS tokens,coalesce(sum(accounted_cny_micros),0) AS cny FROM study_ai_calls WHERE user_id=$1 AND budget_day=$2",
        [claim.userId, day],
      );
      const [global] = await q.query<{
        calls: string;
        tokens: string;
        cny_micros: string;
      }>("SELECT * FROM study_ai_call_budget WHERE day=$1", [day]);
      if (
        Number(user?.calls ?? 0) + 1 > this.policy.userCalls ||
        Number(global?.calls ?? 0) + 1 > this.policy.globalCalls ||
        Number(user?.tokens ?? 0) + tokens > this.policy.userTokens ||
        Number(global?.tokens ?? 0) + tokens > this.policy.globalTokens ||
        Number(user?.cny ?? 0) + cny > this.policy.userCnyMicros ||
        Number(global?.cny_micros ?? 0) + cny > this.policy.globalCnyMicros
      )
        throw quota();
      await q.query(
        "INSERT INTO study_ai_call_budget(day,calls,tokens,cny_micros) VALUES($1,1,$2,$3) ON CONFLICT(day) DO UPDATE SET calls=study_ai_call_budget.calls+1,tokens=study_ai_call_budget.tokens+excluded.tokens,cny_micros=study_ai_call_budget.cny_micros+excluded.cny_micros",
        [day, tokens, cny],
      );
      const c = claim.providerConfig;
      const [call] = await q.query<CallRow>(
        `INSERT INTO study_ai_calls(user_id,job_id,attempt_id,study_set_id,stage_key,request_sha256,purpose,provider,model,price_version,currency,input_limit,output_limit,reserved_tokens,reserved_cny_micros,accounted_tokens,accounted_cny_micros,accounted_calls,status,budget_day) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$14,$15,1,'reserved',$16) RETURNING *,budget_day::text AS budget_day`,
        [
          claim.userId,
          claim.jobId,
          claim.attemptId,
          claim.studySetId,
          input.stageKey,
          input.requestDigest,
          input.purpose,
          c.provider,
          c.model,
          c.provider === "bailian" ? priceVersion : null,
          c.provider === "bailian" ? "CNY" : null,
          input.inputLimit,
          input.outputLimit,
          tokens,
          cny,
          day,
        ],
      );
      return { call: call!, replayed: false };
    }, lock);
  }
  async markSending(claim: ClaimedGeneration, id: string) {
    return this.db.tx(async (q) => {
      await this.fence(q, claim);
      const rows = await q.query(
        `UPDATE study_ai_calls SET status='sending',updated_at=$5 WHERE id=$1 AND attempt_id=$2 AND user_id=$3 AND job_id=$4 AND status='reserved' RETURNING id`,
        [
          id,
          claim.attemptId,
          claim.userId,
          claim.jobId,
          this.now().toISOString(),
        ],
      );
      if (!rows.length) throw conflict();
    }, lock);
  }
  async settle(
    claim: ClaimedGeneration,
    id: string,
    raw: GenerationUsage,
    options: { confirmedNotSent?: boolean } = {},
  ) {
    const usage = validUsage(raw);
    return this.db.tx(async (q) => {
      const [call] = await q.query<CallRow>(
        "SELECT *,budget_day::text AS budget_day FROM study_ai_calls WHERE id=$1 AND attempt_id=$2 AND user_id=$3 AND job_id=$4",
        [id, claim.attemptId, claim.userId, claim.jobId],
      );
      if (!call) return;
      if (call.status === "reported" || call.status === "not_sent") return;
      if (call.status === "unknown" && usage.state !== "reported") return;
      const notSent = usage.state === "not_sent";
      if (notSent && call.status !== "reserved" && !options.confirmedNotSent)
        throw conflict();
      const reported = usage.state === "reported",
        tokens = notSent
          ? 0
          : reported
            ? usage.totalTokens!
            : Number(call.reserved_tokens),
        cny = notSent
          ? 0
          : reported && call.currency === "CNY"
            ? estimateCnyMicros(usage.inputTokens!, usage.outputTokens!)
            : Number(call.reserved_cny_micros),
        count = notSent ? 0 : 1;
      await q.query(
        "UPDATE study_ai_call_budget SET calls=calls+$2,tokens=tokens+$3,cny_micros=cny_micros+$4 WHERE day=$1",
        [
          call.budget_day,
          count - call.accounted_calls,
          tokens - Number(call.accounted_tokens),
          cny - Number(call.accounted_cny_micros),
        ],
      );
      await q.query(
        `UPDATE study_ai_calls SET status=$2,accounted_tokens=$3,accounted_cny_micros=$4,accounted_calls=$5,input_tokens=$6,output_tokens=$7,total_tokens=$8,estimated_cny_micros=$9,reported_cost_credits=$10,provider_request_id=$11,updated_at=$12 WHERE id=$1`,
        [
          id,
          notSent ? "not_sent" : reported ? "reported" : "unknown",
          tokens,
          cny,
          count,
          usage.inputTokens,
          usage.outputTokens,
          usage.totalTokens,
          reported && call.currency === "CNY" ? cny : null,
          call.provider === "openrouter" ? usage.costCredits : null,
          usage.providerRequestId,
          this.now().toISOString(),
        ],
      );
    }, lock);
  }
  async summary(user: string) {
    return this.db.tx(async (q) => {
      await requireActiveUser(q, user);
      const day = this.now().toISOString().slice(0, 10);
      const rows = await q.query(
        `SELECT provider,currency,price_version AS "priceVersion",purpose,count(*) AS "records",coalesce(sum(accounted_calls),0) AS "modelCalls",coalesce(sum(total_tokens) FILTER(WHERE status='reported'),0) AS "reportedTokens",coalesce(sum(accounted_tokens) FILTER(WHERE status IN('sending','unknown')),0) AS "unknownReservedTokens",sum(estimated_cny_micros) AS "estimatedCnyMicros",sum(reported_cost_credits::numeric) AS "reportedCostCredits",count(*) FILTER(WHERE status IN('sending','unknown')) AS "unknownCalls" FROM study_ai_calls WHERE user_id=$1 AND budget_day=$2 GROUP BY provider,currency,price_version,purpose ORDER BY provider,purpose`,
        [user, day],
      );
      return { day, groups: rows, limits: this.policy };
    }, lock);
  }
}

/** Direct providers issue exactly one request. Agent gateways reserve each
 * individual round through the same ledger rather than wrapping the whole turn. */
export function meterDirectProvider(
  provider: GenerationProvider,
  ledger: GenerationCallLedger,
  stage?:{stageKey:string;purpose:Purpose},
): GenerationProvider {
  return {
    config: provider.config,
    ...(provider.supports
      ? { supports: provider.supports.bind(provider) }
      : {}),
    async generate(claim, signal, progress) {
      let call: string | undefined,
        sent = false,
        confirmedNotSent = false,
        usage: GenerationUsage = { ...NOT_SENT_USAGE };
      try {
        const serialized = JSON.stringify([
          claim.providerConfig,
          claim.snapshot,
        ]);
        const reservation = await ledger.reserve(claim, {
          stageKey: stage?.stageKey??"direct-v1",
          purpose:stage?.purpose??(
            ["study-outline-v1","study-plan-profile-v2"].includes(claim.snapshot.promptVersion)
              ? "outline"
              : "answer"),
          requestDigest: createHash("sha256").update(serialized).digest("hex"),
          inputLimit: Buffer.byteLength(serialized) + 16_384,
          outputLimit: claim.providerConfig.maxOutputTokens,
        });
        if (reservation.replayed) throw conflict();
        call = reservation.call.id;
        if (signal.aborted)
          return {
            status: "cancelled",
            result: null,
            errorCode: "cancelled",
            usage,
          };
        await ledger.markSending(claim, call);
        sent = true;
        usage = { ...UNKNOWN_USAGE };
        const result = await provider.generate(claim, signal, progress);
        usage = result.usage;
        // The direct provider's local not_sent result proves no transport dispatch.
        // Recovery reports cannot make this assertion based only on a closed socket.
        confirmedNotSent = usage.state === "not_sent";
        return result;
      } catch (error) {
        return {
          status: signal.aborted ? "cancelled" : "failed",
          result: null,
          errorCode:
            error instanceof GenerationError
              ? error.code
              : "provider_unavailable",
          usage,
        };
      } finally {
        if (call)
          await ledger.settle(
            claim,
            call,
            sent && usage.state === "not_sent" && !confirmedNotSent
              ? { ...UNKNOWN_USAGE }
              : usage,
            { confirmedNotSent },
          );
      }
    },
  };
}
