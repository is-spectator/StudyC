import { randomUUID } from "node:crypto";
import { z } from "zod";
import { LettaAgentClient } from "@letta-ai/letta-agent-sdk/client";
import WebSocket from "ws";
import type { Db, Transaction } from "../db/db.js";
import {
  GenerationError,
  type ClaimedGeneration,
  NOT_SENT_USAGE,
  UNKNOWN_USAGE,
} from "../generation/types.js";
import type { GenerationStore } from "../generation/store.js";
import { GenerationCallLedger } from "../generation/call-ledger.js";
import {
  LearningProfileService,
  EMPTY_PROFILE,
  learningProfileFields,
} from "../services/learning-profile.js";
import { requireActiveUser } from "../services/identity.js";
import {
  LettaMappings,
  type RuntimeMapping,
  type SubmissionMapping,
} from "./mappings.js";
import { LettaExecutionStore } from "./execution-store.js";
import type { RuntimeManagerClient } from "./runtime-manager-client.js";
import type { ResetJournal, ResetRecord } from "./reset-journal.js";
import { queueProfileProjection } from "./memory-records.js";
import { LETTA_SYSTEM } from "./executor.js";
const lock = "studyc:generations";
const unavailable = () =>
  new GenerationError(
    "service_unavailable",
    "学习记忆暂时不可用，请稍后核对状态。",
  );
const conflict = () =>
  new GenerationError(
    "job_conflict",
    "学习记忆已更新或正在清空，请重新读取后操作。",
  );
type Manager = Pick<
  RuntimeManagerClient,
  "prepare" | "ensure" | "stop" | "retire" | "project"
>;
type Reset = {
  id: string;
  user_id: string;
  from_epoch: number;
  to_epoch: number;
  status: "processing" | "completed";
};
type Outbox = {
  id: string;
  user_id: string;
  epoch: number;
  profile_version: number;
  payload: ReturnType<
    typeof import("./memory-records.js").profileProjection
  >["payload"];
  payload_sha256: string;
  lease_token: string;
};
export class MemoryController {
  private running: Promise<void> | undefined;
  private closed = false;
  constructor(
    private db: Db,
    private store: GenerationStore,
    private manager: Manager,
    private journal: ResetJournal,
    private connect = (c: { url: string; authToken: string }) =>
      new LettaAgentClient({
        backend: "remote",
        url: c.url,
        authToken: c.authToken,
        WebSocket: WebSocket as any,
        requestTimeoutMs: 15000,
      }),
  ) {}
  async status(user: string) {
    return this.db.tx(async (q) => {
      await requireActiveUser(q, user);
      let [e] = await q.query<{ epoch: number; state: string }>(
        "SELECT epoch,state FROM study_memory_epochs WHERE user_id=$1 ORDER BY epoch DESC LIMIT 1",
        [user],
      );
      if (!e) {
        const epoch = await new LettaMappings(this.db).epochInTransaction(
          q,
          user,
        );
        e = { epoch, state: "active" };
      }
      const profile = await new LearningProfileService(
        this.db,
      ).readInTransaction(q, user);
      if (e.state === "active" && profile.confirmed)
        await queueProfileProjection(q, user, profile.version, profile.fields);
      const [sync] = await q.query<{ status: string }>(
        "SELECT status FROM study_memory_outbox WHERE user_id=$1 AND epoch=$2 AND profile_version=$3",
        [user, e.epoch, profile.version],
      );
      const candidates = await q.query<{
        id: string;
        field_key: string;
        value: unknown;
        provenance: string;
      }>(
        "SELECT id,field_key,value,provenance FROM study_memory_candidates WHERE user_id=$1 AND epoch=$2 AND status='pending' ORDER BY created_at,id LIMIT 20",
        [user, e.epoch],
      );
      const [reset] = await q.query<Reset>(
        "SELECT * FROM study_memory_resets WHERE user_id=$1 ORDER BY to_epoch DESC LIMIT 1",
        [user],
      );
      return {
        enabled: true,
        epoch: e.epoch,
        state: e.state === "active" ? "ready" : "resetting",
        sync:
          sync?.status === "succeeded"
            ? "synced"
            : sync?.status === "failed"
              ? "pending_retry"
              : sync
                ? "pending"
                : "empty",
        candidates: candidates.map((c) => ({
          id: c.id,
          field: c.field_key,
          value: c.value,
          provenance: c.provenance,
        })),
        reset: reset ? { requestId: reset.id, status: reset.status } : null,
      };
    }, lock);
  }
  async decide(user: string, id: string, raw: unknown) {
    z.uuid().parse(id);
    const input = z
      .object({
        decision: z.enum(["confirm", "reject"]),
        expectedVersion: z.number().int().min(0),
      })
      .strict()
      .parse(raw);
    return this.db.tx(async (q) => {
      await requireActiveUser(q, user);
      const [c] = await q.query<{
        field_key: keyof typeof EMPTY_PROFILE;
        value: unknown;
        status: string;
      }>(
        `SELECT c.* FROM study_memory_candidates c JOIN study_memory_epochs e ON e.user_id=c.user_id AND e.epoch=c.epoch JOIN study_generation_jobs j ON j.id=c.job_id JOIN study_generation_attempts a ON a.id=c.attempt_id WHERE c.id=$1 AND c.user_id=$2 AND e.state='active' AND j.status='succeeded' AND a.status='succeeded' AND j.current_attempt_id=a.id`,
        [id, user],
      );
      if (!c) throw new GenerationError("not_found", "没有找到这项学习偏好。");
      if (
        c.status ===
        { confirm: "confirmed", reject: "rejected" }[input.decision]
      )
        return { replayed: true };
      if (c.status !== "pending") throw conflict();
      if (input.decision === "confirm") {
        const profiles = new LearningProfileService(this.db),
          current = await profiles.readInTransaction(q, user);
        await profiles.editInTransaction(q, user, {
          expectedVersion: input.expectedVersion,
          fields: learningProfileFields.parse({
            ...current.fields,
            [c.field_key]: c.value,
          }),
        });
      }
      await q.query(
        "UPDATE study_memory_candidates SET status=$2,confirmed_at=CASE WHEN $2='confirmed' THEN now() ELSE NULL END WHERE id=$1",
        [id, input.decision === "confirm" ? "confirmed" : "rejected"],
      );
      return { replayed: false };
    }, lock);
  }
  private async apply(q: Transaction, r: ResetRecord) {
    const [exists] = await q.query<Reset>(
      "SELECT * FROM study_memory_resets WHERE id=$1",
      [r.id],
    );
    if (exists) {
      if (exists.user_id !== r.userId || exists.to_epoch !== r.toEpoch)
        throw conflict();
      return;
    }
    await requireActiveUser(q, r.userId);
    const [latest] = await q.query<{ epoch: number }>(
      "SELECT epoch FROM study_memory_epochs WHERE user_id=$1 ORDER BY epoch DESC LIMIT 1",
      [r.userId],
    );
    if (latest && latest.epoch >= r.toEpoch) return;
    if ((latest?.epoch ?? 1) !== r.fromEpoch) throw conflict();
    await q.query(
      "UPDATE study_memory_epochs SET state='revoked',updated_at=now() WHERE user_id=$1 AND state<>'revoked'",
      [r.userId],
    );
    await q.query(
      "INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,$2,'resetting')",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "INSERT INTO study_memory_resets(id,user_id,from_epoch,to_epoch) VALUES($1,$2,$3,$4)",
      [r.id, r.userId, r.fromEpoch, r.toEpoch],
    );
    await q.query(
      "UPDATE study_memory_candidates SET status='discarded' WHERE user_id=$1 AND epoch<$2 AND status<>'discarded'",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "UPDATE study_memory_outbox SET status='discarded',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE user_id=$1 AND epoch<$2",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "UPDATE study_letta_gateway_grants SET status='revoked',updated_at=now() WHERE user_id=$1 AND epoch<$2",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "UPDATE study_letta_conversations SET active=false,status='retired',updated_at=now() WHERE user_id=$1 AND epoch<$2",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "UPDATE study_teaching_conversations SET active=false,status='retired',updated_at=now() WHERE user_id=$1 AND epoch<$2",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "UPDATE study_teaching_agent_bindings SET status='retired',updated_at=now() WHERE user_id=$1 AND epoch<$2",
      [r.userId, r.toEpoch],
    );
    await q.query(
      "UPDATE study_lesson_agent_turns SET disposition='discarded',updated_at=now() WHERE user_id=$1 AND epoch<$2 AND disposition='active'",
      [r.userId, r.toEpoch],
    );
    await this.store.cancelMemoryInTransaction(q, r.userId, r.toEpoch);
    const [p] = await q.query<{ version: number }>(
        "SELECT version FROM study_learning_profiles WHERE user_id=$1",
        [r.userId],
      ),
      version = (p?.version ?? 0) + 1;
    await q.query(
      "INSERT INTO study_learning_profiles(user_id,version,fields,source,confirmed) VALUES($1,$2,$3,'user',true) ON CONFLICT(user_id) DO UPDATE SET version=excluded.version,fields=excluded.fields,updated_at=now()",
      [r.userId, version, JSON.stringify(EMPTY_PROFILE)],
    );
    await q.query(
      "INSERT INTO study_learning_profile_versions(user_id,version,fields,source,confirmed) VALUES($1,$2,$3,'user',true)",
      [r.userId, version, JSON.stringify(EMPTY_PROFILE)],
    );
  }
  async reset(user: string, raw: unknown) {
    const input = z
      .object({
        requestId: z.uuid(),
        expectedEpoch: z.number().int().positive(),
      })
      .strict()
      .parse(raw);
    await this.db.tx(async (q) => {
      await requireActiveUser(q, user);
      const [old] = await q.query<Reset>(
        "SELECT * FROM study_memory_resets WHERE id=$1",
        [input.requestId],
      );
      if (old) {
        if (old.user_id !== user || old.from_epoch !== input.expectedEpoch)
          throw conflict();
        return;
      }
      const epoch = await new LettaMappings(this.db).epochInTransaction(
        q,
        user,
      );
      if (epoch !== input.expectedEpoch) throw conflict();
      const record: ResetRecord = {
        schemaVersion: 1,
        id: input.requestId,
        userId: user,
        fromEpoch: epoch,
        toEpoch: epoch + 1,
      };
      await this.journal.append(record);
      await this.apply(q, record);
    }, lock);
    const status = await this.status(user);
    void this.tick().catch(() => {});
    return status;
  }
  async replayJournal() {
    for (const r of await this.journal.read())
      await this.db.tx(async (q) => {
        const [u] = await q.query(
          "SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL",
          [r.userId],
        );
        if (u) await this.apply(q, r);
      }, lock);
  }
  private async finish(user: string) {
    const token = randomUUID();
    const reset = await this.db.tx(
      async (q) =>
        (
          await q.query<Reset>(
            "UPDATE study_memory_resets SET lease_token=$2,lease_expires_at=clock_timestamp()+interval '120 seconds',updated_at=now() WHERE id=(SELECT id FROM study_memory_resets WHERE user_id=$1 AND status='processing' AND (lease_token IS NULL OR lease_expires_at<clock_timestamp()) ORDER BY to_epoch DESC LIMIT 1) RETURNING *",
            [user, token],
          )
        )[0],
      lock,
    );
    if (!reset) return;
    try {
      const old = await this.db.query<RuntimeMapping>(
        "SELECT * FROM study_letta_runtimes WHERE user_id=$1 AND epoch<$2 AND status<>'retired'",
        [user, reset.to_epoch],
      );
      const execution = new LettaExecutionStore(this.db),
        ledger = new GenerationCallLedger(this.db);
      for (const runtime of old) {
        await this.manager.retire(runtime); // Manager tombstone refuses stale prepare/project/ensure after stop.
        for (const s of await this.db.query<SubmissionMapping>(
          "SELECT * FROM study_letta_submissions WHERE runtime_id=$1 AND status NOT IN ('succeeded','failed','stopped')",
          [runtime.id],
        )) {
          const [a] = await this.db.query<{
            lease_token: string;
            number: number;
            input_snapshot: ClaimedGeneration["snapshot"];
            provider_config: ClaimedGeneration["providerConfig"];
          }>(
            "SELECT a.lease_token,a.number,j.input_snapshot,j.provider_config FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=$1",
            [s.attempt_id],
          );
          if (a) {
            const claim: ClaimedGeneration = {
              jobId: s.job_id,
              attemptId: s.attempt_id,
              userId: user,
              studySetId: s.study_set_id,
              attemptNumber: a.number,
              leaseToken: a.lease_token,
              leaseExpiresAt: new Date(0).toISOString(),
              snapshot: a.input_snapshot,
              providerConfig: a.provider_config,
            };
            for (const call of await this.db.query<{
              id: string;
              status: string;
            }>(
              "SELECT id,status FROM study_ai_calls WHERE attempt_id=$1 AND status IN ('reserved','sending')",
              [s.attempt_id],
            ))
              await ledger.settle(
                claim,
                call.id,
                call.status === "reserved"
                  ? { ...NOT_SENT_USAGE }
                  : { ...UNKNOWN_USAGE },
              );
            await this.store.settle(claim, {
              status: "cancelled",
              result: null,
              errorCode: "memory_reset",
              usage: await execution.usage(s.attempt_id),
            });
          }
          await execution.stopped(s, true, "letta_memory_reset");
        }
        await this.db.query(
          "UPDATE study_letta_runtimes SET status='retired',updated_at=now() WHERE id=$1",
          [runtime.id],
        );
      }
      const runtime = await this.db.tx(async (q) => {
        const [e] = await q.query(
          "SELECT epoch FROM study_memory_epochs WHERE user_id=$1 AND epoch=$2 AND state='resetting'",
          [user, reset.to_epoch],
        );
        if (!e) return null;
        await q.query(
          "INSERT INTO study_letta_runtimes(user_id,epoch,sdk_version,app_version,node_version) VALUES($1,$2,'0.8.90','0.34.77','24.22.1') ON CONFLICT(user_id,epoch) DO NOTHING",
          [user, reset.to_epoch],
        );
        return (
          await q.query<RuntimeMapping>(
            "SELECT * FROM study_letta_runtimes WHERE user_id=$1 AND epoch=$2",
            [user, reset.to_epoch],
          )
        )[0]!;
      }, lock);
      if (!runtime) return;
      const prepared = await this.manager.prepare(runtime);
      await execution.catalog(runtime, prepared.inferenceToken);
      const client = this.connect(await this.manager.ensure(runtime));
      let id: string;
      try {
        const name = "studyc-" + runtime.runtime_key,
          found = (await client.agents.list({ name, limit: 10 })).filter(
            (a) =>
              a.name === name &&
              a.tags?.includes("studyc-runtime:" + runtime.runtime_key),
          );
        if (found.length > 1) throw unavailable();
        id =
          runtime.external_agent_id ??
          found[0]?.id ??
          (await client.createAgent({
            name,
            tags: ["studyc-runtime:" + runtime.runtime_key],
            cwd: "/state/workspace",
            model: "openai-compatible/qwen3.7-plus-2026-05-26",
            systemPrompt: LETTA_SYSTEM,
            human:
              "No confirmed preferences. Use only the current frozen study_profile tool.",
            baseTools: [],
            skillSources: [],
            dreaming: { trigger: "off" },
            memfs: true,
            permissionMode: "strict",
          }));
        const a = await client.agents.retrieve(id);
        if (a.id !== id) throw unavailable();
      } finally {
        await client.close();
      }
      await this.manager.stop(runtime);
      await this.db.tx(async (q) => {
        const [e] = await q.query(
          "SELECT e.epoch FROM study_memory_epochs e JOIN study_memory_resets r ON r.user_id=e.user_id AND r.to_epoch=e.epoch WHERE e.user_id=$1 AND e.epoch=$2 AND e.state='resetting' AND r.lease_token=$3 AND r.lease_expires_at>clock_timestamp()",
          [user, reset.to_epoch, token],
        );
        if (!e) return;
        await q.query(
          "UPDATE study_letta_runtimes SET external_agent_id=$2,status='stopped',error_code=NULL,updated_at=now() WHERE id=$1",
          [runtime.id, id],
        );
        await q.query(
          "UPDATE study_memory_epochs SET state='active',updated_at=now() WHERE user_id=$1 AND epoch=$2",
          [user, reset.to_epoch],
        );
        await q.query(
          "UPDATE study_memory_resets SET status='completed',error_code=NULL,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
          [reset.id, token],
        );
        const p = await new LearningProfileService(this.db).readInTransaction(
          q,
          user,
        );
        await queueProfileProjection(q, user, p.version, p.fields);
      }, lock);
    } catch (e) {
      await this.db.query(
        "UPDATE study_memory_resets SET error_code='runtime_unavailable',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND status='processing' AND lease_token=$2",
        [reset.id, token],
      );
      throw e;
    }
  }
  private async sync() {
    const out = await this.db.tx(async (q) => {
      const [o] = await q.query<Outbox>(
        `SELECT o.* FROM study_memory_outbox o JOIN study_memory_epochs e ON e.user_id=o.user_id AND e.epoch=o.epoch JOIN study_learning_profiles p ON p.user_id=o.user_id AND p.version=o.profile_version JOIN users u ON u.id=o.user_id WHERE e.state='active' AND u.deleted_at IS NULL AND (o.status='queued' OR o.status='failed' AND o.updated_at<clock_timestamp()-interval '10 seconds' OR o.status='running' AND o.lease_expires_at<clock_timestamp()) ORDER BY o.created_at LIMIT 1`,
      );
      if (!o) return null;
      const runtime = await new LettaMappings(this.db).runtimeInTransaction(
          q,
          o.user_id,
        ),
        token = randomUUID();
      await q.query(
        "UPDATE study_memory_outbox SET status='running',attempt_count=attempt_count+1,lease_token=$2,lease_expires_at=clock_timestamp()+interval '30 seconds',runtime_id=$3,updated_at=now() WHERE id=$1",
        [o.id, token, runtime.id],
      );
      return { ...o, lease_token: token, runtime };
    }, lock);
    if (!out) return;
    try {
      const result = await this.manager.project(out.runtime, out.payload);
      if (result.sha256 !== out.payload_sha256) throw unavailable();
      await this.db.tx(async (q) => {
        await q.query(
          `UPDATE study_memory_outbox o SET status='succeeded',lease_token=NULL,lease_expires_at=NULL,error_code=NULL,updated_at=now() WHERE o.id=$1 AND o.lease_token=$2 AND o.status='running' AND o.lease_expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM study_memory_epochs e JOIN study_learning_profiles p ON p.user_id=e.user_id WHERE e.user_id=o.user_id AND e.epoch=o.epoch AND e.state='active' AND p.version=o.profile_version)`,
          [out.id, out.lease_token],
        );
      }, lock);
    } catch {
      await this.db.query(
        "UPDATE study_memory_outbox SET status='failed',lease_token=NULL,lease_expires_at=NULL,error_code='projection_unavailable',updated_at=now() WHERE id=$1 AND lease_token=$2 AND status='running'",
        [out.id, out.lease_token],
      );
    }
  }
  async tick() {
    if (this.closed) return;
    if (this.running) return this.running;
    const run = (async () => {
      for (const r of await this.db.query<{ user_id: string }>(
        "SELECT DISTINCT r.user_id FROM study_memory_resets r JOIN users u ON u.id=r.user_id WHERE r.status='processing' AND u.deleted_at IS NULL",
      ))
        await this.finish(r.user_id).catch(() => {});
      await this.sync();
    })();
    this.running = run;
    try {
      await run;
    } finally {
      if (this.running === run) this.running = undefined;
    }
  }
  async close() {
    this.closed = true;
    await this.running;
  }
}
