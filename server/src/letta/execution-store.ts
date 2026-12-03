import { createHash } from "node:crypto";
import type { Db } from "../db/db.js";
import {
  NOT_SENT_USAGE,
  UNKNOWN_USAGE,
  type ClaimedGeneration,
  type GenerationOutcome,
  type GenerationUsage,
} from "../generation/types.js";
import type { RuntimeMapping } from "./mappings.js";
import { authorizeScopedExecution as authorizeLettaExecution, isTeachingSubmission, type ScopedSubmissionMapping } from "./scoped-execution.js";
import { isTeachingClaim, authorizeTeachingExecution } from "./teaching-tools.js";
const lock = "studyc:generations";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export class LettaExecutionError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const conflict = () => new LettaExecutionError("letta_execution_conflict");
export class LettaExecutionStore {
  constructor(
    private db: Db,
    private now = () => new Date(),
  ) {}
  async catalog(runtime: RuntimeMapping, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw conflict();
    return this.db.tx(async (q) => {
      const [r] = await q.query(
        `SELECT r.id FROM study_letta_runtimes r JOIN study_memory_epochs e ON e.user_id=r.user_id AND e.epoch=r.epoch JOIN users u ON u.id=r.user_id
        WHERE r.id=$1 AND r.user_id=$2 AND r.epoch=$3 AND r.runtime_key=$4 AND e.state IN ('active','resetting') AND u.deleted_at IS NULL`,
        [runtime.id, runtime.user_id, runtime.epoch, runtime.runtime_key],
      );
      if (!r) throw conflict();
      const [old] = await q.query<{
        token_sha256: string;
        status: string;
        submission_id: string | null;
      }>("SELECT * FROM study_letta_gateway_grants WHERE runtime_id=$1", [
        runtime.id,
      ]);
      if (old && old.token_sha256 !== digest(token)) throw conflict();
      if (
        old?.submission_id &&
        (
          await q.query(
            "SELECT id FROM study_letta_submissions WHERE id=$1 AND status IN ('intent','accepted','running','unknown','cancel_requested','quarantined')",
            [old.submission_id],
          )
        ).length
      )
        throw conflict();
      await q.query(
        `INSERT INTO study_letta_gateway_grants(runtime_id,user_id,epoch,token_sha256,status) VALUES($1,$2,$3,$4,'catalog')
        ON CONFLICT(runtime_id) DO UPDATE SET status='catalog',submission_id=NULL,updated_at=now()`,
        [runtime.id, runtime.user_id, runtime.epoch, digest(token)],
      );
    }, lock);
  }
  async catalogAllowed(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    return (
      (
        await this.db.query(
          `SELECT g.runtime_id FROM study_letta_gateway_grants g JOIN study_memory_epochs e ON e.user_id=g.user_id AND e.epoch=g.epoch JOIN users u ON u.id=g.user_id
      WHERE g.token_sha256=$1 AND g.status IN ('catalog','active') AND e.state IN ('active','resetting') AND u.deleted_at IS NULL`,
          [digest(token)],
        )
      ).length === 1
    );
  }
  /** Read-only recovery catalog enables CLI bootstrap, never model POSTs. */
  async recoveryCatalog(runtime: RuntimeMapping, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw conflict();
    await this.db.tx(async (q) => {
      const rows = await q.query(
        `UPDATE study_letta_gateway_grants g SET status='catalog',updated_at=now()
        FROM study_memory_epochs e,users u WHERE g.runtime_id=$1 AND g.user_id=$2 AND g.epoch=$3 AND g.token_sha256=$4
        AND e.user_id=g.user_id AND e.epoch=g.epoch AND e.state IN ('active','resetting') AND u.id=g.user_id AND u.deleted_at IS NULL RETURNING g.runtime_id`,
        [runtime.id, runtime.user_id, runtime.epoch, digest(token)],
      );
      if (!rows.length) throw conflict();
    }, lock);
  }
  async activate(claim: ClaimedGeneration, submission: ScopedSubmissionMapping) {
    return this.db.tx(async (q) => {
      if (isTeachingClaim(claim)) await authorizeTeachingExecution(q, claim, submission.id, this.now());
      const [s] = await q.query<{ id: string; started_at: Date | string }>(
        `SELECT s.id,a.started_at FROM study_letta_submissions s JOIN study_generation_attempts a ON a.id=s.attempt_id JOIN study_generation_jobs j ON j.id=a.job_id
        JOIN study_memory_epochs e ON e.user_id=s.user_id AND e.epoch=s.epoch
        WHERE s.id=$1 AND s.user_id=$2 AND s.attempt_id=$3 AND a.lease_token=$4 AND a.lease_expires_at>$5 AND a.lease_expires_at>clock_timestamp() AND a.status='running' AND j.status='running' AND j.current_attempt_id=a.id AND e.state='active' AND s.status='intent'`,
        [
          submission.id,
          claim.userId,
          claim.attemptId,
          claim.leaseToken,
          this.now().toISOString(),
        ],
      );
      if (!s) throw conflict();
      const active = await q.query(
        "SELECT id FROM study_letta_submissions WHERE id<>$1 AND status IN ('intent','accepted','running','unknown','cancel_requested','quarantined') LIMIT 1",
        [submission.id],
      );
      if (active.length) throw new LettaExecutionError("letta_capacity");
      const grant = await q.query(
        "UPDATE study_letta_gateway_grants SET submission_id=$2,status='active',updated_at=now() WHERE runtime_id=$1 AND user_id=$3 AND epoch=$4 AND status IN ('catalog','revoked') RETURNING runtime_id",
        [submission.runtime_id, submission.id, claim.userId, submission.epoch],
      );
      if (!grant.length) throw conflict();
      await q.query(
        "UPDATE study_letta_submissions SET checkpoint=checkpoint||$2::jsonb,updated_at=now() WHERE id=$1",
        [
          submission.id,
          JSON.stringify({
            leaseTokenSha256: digest(claim.leaseToken),
            deadline: new Date(
              new Date(s.started_at).getTime() + 90000,
            ).toISOString(),
          }),
        ],
      );
    }, lock);
  }
  async beforeSend(claim: ClaimedGeneration, id: string) {
    return this.db.tx(async (q) => {
      if (isTeachingClaim(claim)) await authorizeTeachingExecution(q, claim, id, this.now());
      const rows = await q.query(
        `UPDATE study_letta_submissions s SET submitted_at=$5,checkpoint=checkpoint||'{"phase":"sending"}'::jsonb,updated_at=$5
        FROM study_generation_attempts a,study_generation_jobs j WHERE s.id=$1 AND s.attempt_id=$2 AND s.user_id=$3 AND s.status='intent'
        AND a.id=s.attempt_id AND a.lease_token=$4 AND a.status='running' AND a.lease_expires_at>$5 AND a.lease_expires_at>clock_timestamp() AND j.id=a.job_id AND j.status='running' AND j.current_attempt_id=a.id RETURNING s.id`,
        [
          id,
          claim.attemptId,
          claim.userId,
          claim.leaseToken,
          this.now().toISOString(),
        ],
      );
      if (!rows.length) throw conflict();
    }, lock);
  }
  async accepted(claim: ClaimedGeneration, id: string) {
    await this.db.tx(async (q) => {
      const rows = await q.query(
        `UPDATE study_letta_submissions SET status=CASE WHEN status='intent' THEN 'accepted' ELSE status END,accepted_at=coalesce(accepted_at,$4),updated_at=$4
        WHERE id=$1 AND attempt_id=$2 AND user_id=$3 AND status IN ('intent','accepted','running')
        AND EXISTS(SELECT 1 FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=attempt_id AND a.lease_token=$5 AND a.lease_expires_at>$4 AND a.lease_expires_at>clock_timestamp() AND a.status='running' AND j.status='running' AND j.current_attempt_id=a.id) RETURNING id`,
        [
          id,
          claim.attemptId,
          claim.userId,
          this.now().toISOString(),
          claim.leaseToken,
        ],
      );
      if (rows.length) {
        await authorizeLettaExecution(q, claim, id, this.now());
        await q.query(
          "INSERT INTO study_letta_events(submission_id,user_id,event_key,kind,checkpoint) VALUES($1,$2,'accepted:queue','accepted','{\"evidence\":\"queue_otid\"}') ON CONFLICT(submission_id,event_key) DO NOTHING",
          [id, claim.userId],
        );
      }
    }, lock);
  }
  async claimForToken(
    token: string,
    options: { allowClosed?: boolean } = {},
  ): Promise<{ claim: ClaimedGeneration; submission: ScopedSubmissionMapping }> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw conflict();
    return this.db.tx(async (q) => {
      const [s] = await q.query<ScopedSubmissionMapping>(
        `SELECT s.* FROM study_letta_gateway_grants g JOIN study_letta_submissions s ON s.id=g.submission_id
        WHERE g.token_sha256=$1 AND g.status='active' AND g.runtime_id=s.runtime_id AND g.user_id=s.user_id AND g.epoch=s.epoch AND s.status IN ('intent','accepted','running')`,
        [digest(token)],
      );
      if (!s) throw conflict();
      if (s.status === "intent") {
        if (s.checkpoint.phase !== "sending") throw conflict();
        // A model request is positive evidence that the intended input reached the runtime.
        await q.query(
          "UPDATE study_letta_submissions SET status='running',accepted_at=coalesce(accepted_at,$2),updated_at=$2 WHERE id=$1",
          [s.id, this.now().toISOString()],
        );
        s.status = "running";
        await q.query(
          "INSERT INTO study_letta_events(submission_id,user_id,event_key,kind,checkpoint) VALUES($1,$2,'accepted:model','accepted','{\"evidence\":\"model_request_observed\"}') ON CONFLICT(submission_id,event_key) DO NOTHING",
          [s.id, s.user_id],
        );
      }
      const [row] = await q.query<{
        lease_token: string;
        lease_expires_at: Date | string;
        number: number;
        input_snapshot: ClaimedGeneration["snapshot"];
        provider_config: ClaimedGeneration["providerConfig"];
      }>(
        `SELECT a.lease_token,a.lease_expires_at,a.number,j.input_snapshot,j.provider_config FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.id=$2`,
        [s.attempt_id, s.job_id],
      );
      if (
        !row ||
        row.provider_config.provider !== "bailian" ||
        row.provider_config.execution !== "letta" ||
        s.checkpoint.leaseTokenSha256 !== digest(row.lease_token ?? "")
      )
        throw conflict();
      const claim: ClaimedGeneration = {
        jobId: s.job_id,
        attemptId: s.attempt_id,
        userId: s.user_id,
        studySetId: s.study_set_id,
        attemptNumber: row.number,
        leaseToken: row.lease_token,
        leaseExpiresAt: new Date(row.lease_expires_at).toISOString(),
        snapshot: row.input_snapshot,
        providerConfig: row.provider_config,
      };
      await authorizeLettaExecution(q, claim, s.id, this.now());
      if (
        !options.allowClosed &&
        (
          await q.query(
            "SELECT id FROM study_letta_events WHERE submission_id=$1 AND kind='tool' AND checkpoint->>'name'='StructuredOutput' LIMIT 1",
            [s.id],
          )
        ).length
      )
        throw new LettaExecutionError("letta_structured_output_closed");
      return { claim, submission: s };
    }, lock);
  }
  async terminal(
    claim: ClaimedGeneration,
    id: string,
    outcome: GenerationOutcome,
    runIds: string[] = [],
  ) {
    if (
      runIds.length > 20 ||
      runIds.some((id) => !/^[A-Za-z0-9._:-]{1,256}$/.test(id))
    )
      throw conflict();
    return this.db.tx(async (q) => {
      await authorizeLettaExecution(q, claim, id, this.now());
      const [old] = await q.query<{ checkpoint: Record<string, unknown> }>(
        "SELECT checkpoint FROM study_letta_submissions WHERE id=$1",
        [id],
      );
      if (old?.checkpoint.outcome) throw conflict();
      await q.query(
        "UPDATE study_letta_submissions SET status=$2,checkpoint=checkpoint||$3::jsonb,terminal_at=$4,updated_at=$4,run_ids=$5 WHERE id=$1",
        [
          id,
          outcome.status === "succeeded" ? "succeeded" : "failed",
          JSON.stringify({ phase: "terminal", outcome }),
          this.now().toISOString(),
          [...new Set(runIds)],
        ],
      );
      await q.query(
        "INSERT INTO study_letta_events(submission_id,user_id,event_key,kind,checkpoint) VALUES($1,$2,'terminal','terminal',$3)",
        [
          id,
          claim.userId,
          JSON.stringify({
            status: outcome.status,
            resultSha256: digest(JSON.stringify(outcome.result)),
          }),
        ],
      );
      await q.query(
        "UPDATE study_letta_gateway_grants SET status='revoked',updated_at=now() WHERE submission_id=$1",
        [id],
      );
    }, lock);
  }
  async unresolved(id: string, code = "transport_unknown") {
    await this.db.tx(async (q) => {
      await q.query(
        "UPDATE study_letta_submissions SET status='unknown',error_code=$2,updated_at=now() WHERE id=$1 AND status IN ('intent','accepted','running','cancel_requested')",
        [id, code],
      );
      await q.query(
        "UPDATE study_letta_gateway_grants SET status='revoked',updated_at=now() WHERE submission_id=$1",
        [id],
      );
    }, lock);
  }
  async revoke(id: string) {
    await this.db.tx(async (q) => {
      await q.query(
        "UPDATE study_letta_gateway_grants SET status='revoked',updated_at=now() WHERE submission_id=$1",
        [id],
      );
      await q.query(
        "UPDATE study_letta_submissions SET status='cancel_requested',updated_at=now() WHERE id=$1 AND status IN ('intent','accepted','running')",
        [id],
      );
    }, lock);
  }
  async stopped(
    submission: ScopedSubmissionMapping,
    confirmed: boolean,
    reason: string,
    details: Record<string, boolean | string> = {},
  ) {
    await this.db.tx(async (q) => {
      const rows = await q.query(
        "UPDATE study_letta_submissions SET status=$2,error_code=$3,checkpoint=checkpoint||$4::jsonb,terminal_at=CASE WHEN $5 THEN now() ELSE NULL END,updated_at=now() WHERE id=$1 AND user_id=$6 AND runtime_id=$7 AND status NOT IN ('succeeded','failed','stopped') RETURNING id",
        [
          submission.id,
          confirmed ? "stopped" : "quarantined",
          reason,
          JSON.stringify({
            phase: confirmed ? "stopped" : "stop_unconfirmed",
            ...details,
          }),
          confirmed,
          submission.user_id,
          submission.runtime_id,
        ],
      );
      if (rows.length) {
        await q.query(
          "UPDATE study_letta_runtimes SET status=$2,error_code=$3,updated_at=now() WHERE id=$1 AND user_id=$4 AND epoch=$5",
          [
            submission.runtime_id,
            confirmed ? "stopped" : "quarantined",
            reason,
            submission.user_id,
            submission.epoch,
          ],
        );
        if (isTeachingSubmission(submission)) {
          await q.query("UPDATE study_teaching_conversations SET active=false,status='retired',updated_at=now() WHERE id=$1 AND user_id=$2", [submission.teaching_conversation_id, submission.user_id]);
        } else {
          await q.query("UPDATE study_letta_conversations SET active=false,status='retired',updated_at=now() WHERE id=$1 AND user_id=$2", [submission.conversation_id, submission.user_id]);
        }
      }
      await q.query(
        "UPDATE study_letta_gateway_grants SET status='revoked',updated_at=now() WHERE submission_id=$1",
        [submission.id],
      );
    }, lock);
  }
  async usage(attempt: string): Promise<GenerationUsage> {
    const rows = await this.db.query<{
      status: string;
      input_tokens: number | string | null;
      output_tokens: number | string | null;
      total_tokens: number | string | null;
    }>(
      "SELECT status,input_tokens,output_tokens,total_tokens FROM study_ai_calls WHERE attempt_id=$1",
      [attempt],
    );
    const sent = rows.filter((r) => r.status !== "not_sent");
    if (!sent.length) return { ...NOT_SENT_USAGE };
    if (sent.some((r) => r.status !== "reported")) return { ...UNKNOWN_USAGE };
    return {
      state: "reported",
      inputTokens: sent.reduce((n, r) => n + Number(r.input_tokens), 0),
      outputTokens: sent.reduce((n, r) => n + Number(r.output_tokens), 0),
      totalTokens: sent.reduce((n, r) => n + Number(r.total_tokens), 0),
      providerRequestId: null,
      costCredits: null,
    };
  }
  async stale() {
    return this.db.query<ScopedSubmissionMapping & { runtime: RuntimeMapping }>(
      `SELECT s.*,row_to_json(r) AS runtime FROM study_letta_submissions s JOIN study_letta_runtimes r ON r.id=s.runtime_id
      JOIN study_generation_attempts a ON a.id=s.attempt_id JOIN study_generation_jobs j ON j.id=s.job_id
      WHERE s.status IN ('intent','accepted','running','unknown','cancel_requested','quarantined')
        AND (s.status IN ('unknown','quarantined') OR a.status<>'running' OR a.lease_expires_at<=$1 OR j.status<>'running' OR j.current_attempt_id<>a.id)
      ORDER BY s.created_at LIMIT 20`,
      [this.now().toISOString()],
    );
  }
}
