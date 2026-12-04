import { GenerationError } from "../generation/types.js";
import { createHash } from "node:crypto";
import type { Transaction } from "../db/db.js";
import type { LearningProfileFields } from "../services/learning-profile.js";
export function profileProjection(
  epoch: number,
  version: number,
  fields: LearningProfileFields,
) {
  const payload = {
    schemaVersion: 1,
    epoch,
    profileVersion: version,
    fields: {
      goal: fields.goal,
      dailyMinutes: fields.dailyMinutes,
      language: fields.language,
      explanationStyle: fields.explanationStyle,
    },
  };
  return {
    payload,
    sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  };
}
/** Runs in the same transaction as the authoritative user edit. No native model write. */
export async function queueProfileProjection(
  q: Transaction,
  user: string,
  version: number,
  fields: LearningProfileFields,
) {
  const [epoch] = await q.query<{ epoch: number; state: string }>(
    "SELECT epoch,state FROM study_memory_epochs WHERE user_id=$1 ORDER BY epoch DESC LIMIT 1",
    [user],
  );
  if (!epoch) return;
  if (epoch.state !== "active")
    throw new GenerationError(
      "job_conflict",
      "学习记忆正在清空，请稍后重新读取档案。",
    );
  const { payload, sha256 } = profileProjection(epoch.epoch, version, fields);
  await q.query(
    "UPDATE study_memory_outbox SET status='discarded',lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE user_id=$1 AND epoch=$2 AND profile_version<$3 AND status<>'succeeded'",
    [user, epoch.epoch, version],
  );
  await q.query(
    "INSERT INTO study_memory_outbox(user_id,epoch,profile_version,payload,payload_sha256) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,epoch,profile_version) DO NOTHING",
    [user, epoch.epoch, version, JSON.stringify(payload), sha256],
  );
}
export function explicitPreferenceCandidates(question: string) {
  // Deliberately narrow literal statements; neither model guesses nor material text
  // become confirmed preferences. Candidate values still require the user's click.
  const values: Partial<LearningProfileFields> = {};
  const daily = question.match(
    /(?:我)?每天(?:可以|可|能)?(?:学习|学|用)?\s*(15|30|45|60)\s*分钟/u,
  );
  if (daily) values.dailyMinutes = Number(daily[1]) as 15 | 30 | 45 | 60;
  if (/我(?:更)?喜欢(?:先)?举例/u.test(question))
    values.explanationStyle = "examples_first";
  if (/我(?:更)?喜欢分步骤/u.test(question))
    values.explanationStyle = "steps_first";
  if (/请(?:一直|以后|优先)用中文/u.test(question)) values.language = "zh-CN";
  if (
    /please (?:always|continue to) (?:answer|explain) in english/i.test(
      question,
    )
  )
    values.language = "en";
  return values;
}
export async function stageCommittedPreferences(
  q: Transaction,
  user: string,
  job: string,
  attempt: string,
) {
  const [row] = await q.query<{
    epoch: number;
    question: string;
    result: { insufficientEvidence?: boolean };
  }>(
    `SELECT c.epoch,t.question,j.result FROM study_generation_jobs j JOIN study_generation_attempts a ON a.id=j.current_attempt_id JOIN study_letta_job_contexts c ON c.job_id=j.id JOIN study_memory_epochs e ON e.user_id=c.user_id AND e.epoch=c.epoch JOIN study_chat_turns t ON t.job_id=j.id WHERE j.id=$1 AND j.user_id=$2 AND a.id=$3 AND j.status='succeeded' AND a.status='succeeded' AND e.state='active'`,
    [job, user, attempt],
  );
  if (!row || row.result?.insufficientEvidence) return;
  for (const [field, value] of Object.entries(
    explicitPreferenceCandidates(row.question),
  ))
    await q.query(
      "INSERT INTO study_memory_candidates(user_id,epoch,job_id,attempt_id,field_key,value,provenance) VALUES($1,$2,$3,$4,$5,$6,'explicit') ON CONFLICT(job_id,field_key) DO NOTHING",
      [user, row.epoch, job, attempt, field, JSON.stringify(value)],
    );
}
/** Deletion/reset takes precedence over idempotent mutation replay. GET history
 * remains readable, but even a previously used POST key cannot reactivate it. */
export async function requireCurrentMemoryContext(
  q: Transaction,
  user: string,
  job: string,
) {
  const [revoked] = await q.query(
    `SELECT j.id FROM study_generation_jobs j JOIN study_memory_epochs e ON e.user_id=j.user_id AND e.state<>'revoked'
     LEFT JOIN study_letta_job_contexts c ON c.job_id=j.id LEFT JOIN study_lesson_agent_turns lesson ON lesson.job_id=j.id
     WHERE j.id=$1 AND j.user_id=$2 AND (e.state<>'active' OR c.job_id IS NOT NULL AND c.epoch<>e.epoch
       OR lesson.job_id IS NOT NULL AND lesson.epoch<>e.epoch
       OR c.job_id IS NULL AND lesson.job_id IS NULL AND e.epoch>1 AND j.created_at<e.created_at)`,
    [job, user],
  );
  if (revoked)
    throw new GenerationError(
      "job_conflict",
      "学习记忆已清空，这份旧请求不能重试，请重新发起请求。",
    );
}
