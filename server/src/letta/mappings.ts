import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db, Transaction } from "../db/db.js";
import { requireActiveUser } from "../services/identity.js";
import { requireVisibleSet } from "../services/set-visibility.js";
import {
  LearningProfileService,
  EMPTY_PROFILE,
  learningProfileFields,
  type LearningProfileFields,
} from "../services/learning-profile.js";
import {
  GenerationError,
  type ClaimedGeneration,
  type SourceSnapshot,
} from "../generation/types.js";
const lock = "studyc:generations";
const uuid = z.uuid(),
  canonical = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9._:-]+$/);
export type RuntimeMapping = {
  id: string;
  user_id: string;
  epoch: number;
  runtime_key: string;
  external_agent_id: string | null;
  status:
    | "pending"
    | "starting"
    | "ready"
    | "stopping"
    | "stopped"
    | "failed"
    | "quarantined"
    | "retired";
  sdk_version: "0.8.90";
  app_version: "0.34.77";
  node_version: "24.22.1";
};
export type ConversationMapping = {
  id: string;
  user_id: string;
  epoch: number;
  runtime_id: string;
  study_set_id: string;
  thread_id: string;
  source_scope_sha256: string;
  context_version: number;
  external_conversation_id: string | null;
  active: boolean;
  status: "intent" | "ready" | "unknown" | "retired";
};
export type SubmissionMapping = {
  id: string;
  user_id: string;
  epoch: number;
  runtime_id: string;
  conversation_id: string;
  study_set_id: string;
  job_id: string;
  attempt_id: string;
  otid: string;
  request_sha256: string;
  source_scope_sha256: string;
  status: string;
  run_ids: string[];
  checkpoint: Record<string, unknown>;
};
export type JobContextMapping = {
  job_id: string;
  user_id: string;
  epoch: number;
  study_set_id: string;
  thread_id: string | null;
  source_scope_sha256: string;
  profile_version: number | null;
  profile_fields: LearningProfileFields;
  created_at: Date | string;
};
const conflict = () =>
  new GenerationError(
    "job_conflict",
    "执行上下文已失效或需要核对，请重新发起请求。",
  );
const missing = () =>
  new GenerationError("not_found", "没有找到这份执行记录。");
export function sourceScopeHash(
  sources: Pick<SourceSnapshot, "materialId" | "version" | "bodySha256">[],
): string {
  if (sources.length < 1 || sources.length > 5)
    throw new GenerationError("invalid_input", "资料范围无效。");
  const values = sources
    .map((s) => ({
      materialId: uuid.parse(s.materialId).toLowerCase(),
      version: z.number().int().positive().max(2147483647).parse(s.version),
      bodySha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(s.bodySha256),
    }))
    .sort((a, b) => a.materialId.localeCompare(b.materialId));
  if (new Set(values.map((s) => s.materialId)).size !== values.length)
    throw new GenerationError("invalid_input", "资料范围重复。");
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}
/** Internal controller service: none of these IDs, paths or methods are browser inputs. */
export class LettaMappings {
  constructor(
    private db: Db,
    private now = () => new Date(),
  ) {}
  async epochInTransaction(q: Transaction, user: string): Promise<number> {
    await requireActiveUser(q, user);
    const [current] = await q.query<{ epoch: number; state: string }>(
      "SELECT epoch,state FROM study_memory_epochs WHERE user_id=$1 ORDER BY epoch DESC LIMIT 1",
      [user],
    );
    if (current) {
      if (current.state !== "active") throw conflict();
      return current.epoch;
    }
    await q.query(
      "INSERT INTO study_memory_epochs(user_id,epoch,state) VALUES($1,1,'active')",
      [user],
    );
    return 1;
  }
  async runtimeInTransaction(
    q: Transaction,
    user: string,
  ): Promise<RuntimeMapping> {
    const epoch = await this.epochInTransaction(q, user);
    const [r] = await q.query<RuntimeMapping>(
      `INSERT INTO study_letta_runtimes(user_id,epoch,sdk_version,app_version,node_version) VALUES($1,$2,'0.8.90','0.34.77','24.22.1') ON CONFLICT(user_id,epoch) DO NOTHING RETURNING *`,
      [user, epoch],
    );
    return (
      r ??
      (
        await q.query<RuntimeMapping>(
          "SELECT * FROM study_letta_runtimes WHERE user_id=$1 AND epoch=$2",
          [user, epoch],
        )
      )[0]!
    );
  }
  async ensureRuntime(user: string) {
    uuid.parse(user);
    return this.db.tx((q) => this.runtimeInTransaction(q, user), lock);
  }
  async freezeJobInTransaction(
    q: Transaction,
    user: string,
    set: string,
    jobId: string,
    thread: string | null = null,
    override?: { version: number | null; fields: LearningProfileFields },
  ): Promise<JobContextMapping> {
    await requireVisibleSet(q, user, set);
    uuid.parse(jobId);
    if (thread !== null) uuid.parse(thread);
    const epoch = await this.epochInTransaction(q, user);
    const [job] = await q.query<{
      input_snapshot: { sources: SourceSnapshot[] };
      created_at: Date | string;
    }>(
      "SELECT input_snapshot,created_at FROM study_generation_jobs WHERE id=$1 AND user_id=$2 AND study_set_id=$3",
      [jobId, user, set],
    );
    if (!job) throw missing();
    const scope = sourceScopeHash(job.input_snapshot.sources);
    const [old] = await q.query<JobContextMapping>(
      "SELECT * FROM study_letta_job_contexts WHERE job_id=$1 AND user_id=$2",
      [jobId, user],
    );
    if (old) {
      if (
        old.epoch !== epoch ||
        old.thread_id !== thread ||
        old.source_scope_sha256 !== scope
      )
        throw conflict();
      return old;
    }
    const [current] = await q.query<{ created_at: Date | string }>(
      "SELECT created_at FROM study_memory_epochs WHERE user_id=$1 AND epoch=$2",
      [user, epoch],
    );
    if (epoch > 1 && new Date(job.created_at) < new Date(current!.created_at))
      throw conflict();
    const profile = await new LearningProfileService(this.db).readInTransaction(
      q,
      user,
    );
    if (override) {
      override = {
        version: override.version,
        fields: learningProfileFields.parse(override.fields),
      };
      if (
        override.version === null
          ? JSON.stringify(override.fields) !== JSON.stringify(EMPTY_PROFILE)
          : !profile.confirmed ||
            override.version !== profile.version ||
            JSON.stringify(override.fields) !== JSON.stringify(profile.fields)
      )
        throw conflict();
    }
    return (
      await q.query<JobContextMapping>(
        `INSERT INTO study_letta_job_contexts(job_id,user_id,epoch,study_set_id,thread_id,source_scope_sha256,profile_version,profile_fields) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          jobId,
          user,
          epoch,
          set,
          thread,
          scope,
          override
            ? override.version
            : profile.confirmed
              ? profile.version
              : null,
          JSON.stringify(override ? override.fields : profile.fields),
        ],
      )
    )[0]!;
  }
  async freezeJob(
    user: string,
    set: string,
    jobId: string,
    thread: string | null = null,
  ) {
    return this.db.tx(
      (q) => this.freezeJobInTransaction(q, user, set, jobId, thread),
      lock,
    );
  }
  async runtime(user: string, id: string) {
    uuid.parse(id);
    return this.db.tx(async (q) => {
      const epoch = await this.epochInTransaction(q, user);
      const [r] = await q.query<RuntimeMapping>(
        "SELECT * FROM study_letta_runtimes WHERE id=$1 AND user_id=$2 AND epoch=$3",
        [id, user, epoch],
      );
      if (!r) throw missing();
      return r;
    }, lock);
  }
  async bindAgent(user: string, id: string, external: string) {
    uuid.parse(id);
    canonical.parse(external);
    return this.db.tx(async (q) => {
      const epoch = await this.epochInTransaction(q, user);
      const [r] = await q.query<RuntimeMapping>(
        "SELECT * FROM study_letta_runtimes WHERE id=$1 AND user_id=$2 AND epoch=$3",
        [id, user, epoch],
      );
      if (!r) throw missing();
      if (r.external_agent_id !== null && r.external_agent_id !== external)
        throw conflict();
      return (
        await q.query<RuntimeMapping>(
          "UPDATE study_letta_runtimes SET external_agent_id=$2,status='ready',error_code=NULL,updated_at=now() WHERE id=$1 RETURNING *",
          [id, external],
        )
      )[0]!;
    }, lock);
  }
  async ensureConversation(
    user: string,
    set: string,
    thread: string,
    sources: Pick<SourceSnapshot, "materialId" | "version" | "bodySha256">[],
    options: { rotate?: boolean } = {},
  ) {
    uuid.parse(set);
    uuid.parse(thread);
    const hash = sourceScopeHash(sources);
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const [t] = await q.query(
        "SELECT id FROM study_chat_threads WHERE id=$1 AND user_id=$2 AND study_set_id=$3",
        [thread, user, set],
      );
      if (!t) throw missing();
      for (const source of sources) {
        const [material] = await q.query(
          "SELECT id FROM study_materials WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND version>=$4",
          [source.materialId, user, set, source.version],
        );
        if (!material) throw missing();
      }
      const runtime = await this.runtimeInTransaction(q, user);
      const [old] = await q.query<ConversationMapping>(
        "SELECT * FROM study_letta_conversations WHERE thread_id=$1 AND source_scope_sha256=$2 AND epoch=$3 AND active",
        [thread, hash, runtime.epoch],
      );
      if (old && !options.rotate) return old;
      if (old)
        await q.query(
          "UPDATE study_letta_conversations SET active=false,status='retired',updated_at=now() WHERE id=$1",
          [old.id],
        );
      const [latest] = await q.query<{ version: number }>(
        "SELECT coalesce(max(context_version),0)::integer AS version FROM study_letta_conversations WHERE thread_id=$1 AND source_scope_sha256=$2 AND epoch=$3",
        [thread, hash, runtime.epoch],
      );
      return (
        await q.query<ConversationMapping>(
          `INSERT INTO study_letta_conversations(user_id,epoch,runtime_id,study_set_id,thread_id,source_scope_sha256,context_version) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [
            user,
            runtime.epoch,
            runtime.id,
            set,
            thread,
            hash,
            latest!.version + 1,
          ],
        )
      )[0]!;
    }, lock);
  }
  async bindConversation(user: string, id: string, external: string) {
    uuid.parse(id);
    canonical.parse(external);
    return this.db.tx(async (q) => {
      const epoch = await this.epochInTransaction(q, user);
      const [old] = await q.query<ConversationMapping>(
        "SELECT * FROM study_letta_conversations WHERE id=$1 AND user_id=$2 AND epoch=$3 AND active",
        [id, user, epoch],
      );
      if (!old) throw missing();
      await requireVisibleSet(q, user, old.study_set_id);
      if (
        old.external_conversation_id !== null &&
        old.external_conversation_id !== external
      )
        throw conflict();
      return (
        await q.query<ConversationMapping>(
          "UPDATE study_letta_conversations SET external_conversation_id=$2,status='ready',updated_at=now() WHERE id=$1 RETURNING *",
          [id, external],
        )
      )[0]!;
    }, lock);
  }
  async intent(claim: ClaimedGeneration, conversationId: string) {
    uuid.parse(conversationId);
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, claim.userId, claim.studySetId);
      const epoch = await this.epochInTransaction(q, claim.userId),
        scope = sourceScopeHash(claim.snapshot.sources);
      const [binding] = await q.query<ConversationMapping>(
        `SELECT c.* FROM study_letta_conversations c JOIN study_letta_runtimes r ON r.id=c.runtime_id WHERE c.id=$1 AND c.user_id=$2 AND c.study_set_id=$3 AND c.epoch=$4 AND c.active AND c.status='ready' AND r.status='ready'`,
        [conversationId, claim.userId, claim.studySetId, epoch],
      );
      if (!binding || binding.source_scope_sha256 !== scope) throw conflict();
      const [context] = await q.query(
        "SELECT * FROM study_letta_job_contexts WHERE job_id=$1 AND user_id=$2 AND epoch=$3 AND source_scope_sha256=$4 AND thread_id=$5",
        [claim.jobId, claim.userId, epoch, scope, binding.thread_id],
      );
      if (!context) throw conflict();
      const [lease] = await q.query(
        `SELECT a.id FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=$1 AND a.job_id=$2 AND a.user_id=$3 AND a.lease_token=$4 AND a.status='running' AND j.status='running' AND j.current_attempt_id=a.id AND a.lease_expires_at>$5 AND a.lease_expires_at>clock_timestamp() AND j.provider_config=$6::jsonb AND j.input_snapshot=$7::jsonb`,
        [
          claim.attemptId,
          claim.jobId,
          claim.userId,
          claim.leaseToken,
          this.now().toISOString(),
          JSON.stringify(claim.providerConfig),
          JSON.stringify(claim.snapshot),
        ],
      );
      if (!lease) throw conflict();
      const digest = createHash("sha256")
        .update(
          JSON.stringify({
            snapshot: claim.snapshot,
            provider: claim.providerConfig,
            conversation: binding.id,
            epoch,
            profileVersion: context.profile_version,
            profile: context.profile_fields,
          }),
        )
        .digest("hex");
      const [old] = await q.query<SubmissionMapping>(
        "SELECT * FROM study_letta_submissions WHERE attempt_id=$1",
        [claim.attemptId],
      );
      if (old) {
        if (old.request_sha256 !== digest) throw conflict();
        return { submission: old, replayed: true };
      }
      const [row] = await q.query<SubmissionMapping>(
        `INSERT INTO study_letta_submissions(user_id,epoch,runtime_id,conversation_id,study_set_id,job_id,attempt_id,request_sha256,source_scope_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          claim.userId,
          epoch,
          binding.runtime_id,
          binding.id,
          claim.studySetId,
          claim.jobId,
          claim.attemptId,
          digest,
          scope,
        ],
      );
      return { submission: row!, replayed: false };
    }, lock);
  }
}
