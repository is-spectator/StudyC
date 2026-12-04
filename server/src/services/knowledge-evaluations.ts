import { randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { aggregateKnowledgeEvidence, evaluateKnowledgeHistory, KNOWLEDGE_STATE_POLICY_VERSION, type KnowledgeStateEntry } from "../teaching/knowledge-state.js";
import { SEGMENT_KNOWLEDGE_STANDARD_VERSION } from "../teaching/knowledge-objectives.js";
import { CURRICULUM_KNOWLEDGE_OBJECTIVES, CURRICULUM_KNOWLEDGE_STANDARD_VERSION } from "../teaching/curriculum-knowledge.js";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { requireActiveUser } from "./identity.js";
import { readKnowledgeEvidence } from "./knowledge-evidence-source.js";
import { readCurriculumEvidence } from "./curriculum-evidence-source.js";

// Both streams are notifications only. Readers reconstruct immutable source
// attempts; combining streams must not create another count for the same answer.
const pendingNotifications = `
  SELECT o.id,o.user_id,o.learner_id,o.created_at
  FROM study_lesson_outbox o LEFT JOIN study_knowledge_outbox_receipts r ON r.outbox_id=o.id AND r.policy_version=$1
  WHERE r.outbox_id IS NULL
  UNION ALL
  SELECT o.id,o.user_id,o.learner_id,o.created_at
  FROM study_curriculum_outbox o LEFT JOIN study_curriculum_outbox_receipts r ON r.outbox_id=o.id AND r.policy_version=$1
  WHERE r.outbox_id IS NULL`;

export interface KnowledgeStatusesView {
  authority: "learning_evidence";
  evaluation: "computed";
  policyVersion: typeof KNOWLEDGE_STATE_POLICY_VERSION;
  entries: KnowledgeStateEntry[];
}

/** Rebuildable, versioned projection over immutable answers, never parent marks.
 * Uses the lesson writer's lock so a receipt cannot overtake a committed answer.
 * Historical raw checks remain untouched; the adapter explicitly regrades them.
 */
export class KnowledgeEvaluationService {
  constructor(private readonly db: Db, private readonly hooks: { beforeCommit?: () => Promise<void> } = {}) {}

  async rebuild(user: string): Promise<KnowledgeStatusesView> {
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const [identity] = await q.query<{id:string}>("SELECT id FROM study_learner_identities WHERE user_id=$1", [user]);
      const view = (entries: KnowledgeStateEntry[]): KnowledgeStatusesView => ({ authority: "learning_evidence", evaluation: "computed", policyVersion: KNOWLEDGE_STATE_POLICY_VERSION, entries });
      // A read doesn't manufacture a learner or parental profile.
      if (!identity) return view([...aggregateKnowledgeEvidence([]), ...CURRICULUM_KNOWLEDGE_OBJECTIVES.map(objective => evaluateKnowledgeHistory(objective, []))]);
      const learner = identity.id;
      const source = await readKnowledgeEvidence(q, user, learner);
      const curriculum = await readCurriculumEvidence(q, user, learner);
      const entries = [...aggregateKnowledgeEvidence(source.evidence), ...CURRICULUM_KNOWLEDGE_OBJECTIVES.map(objective => evaluateKnowledgeHistory(objective, curriculum.histories[objective.knowledgeId] ?? []))];
      const digest = courseContentHash({ source: source.sourceDigest, curriculum: curriculum.sourceDigest, policy: KNOWLEDGE_STATE_POLICY_VERSION,
        standards: [SEGMENT_KNOWLEDGE_STANDARD_VERSION, CURRICULUM_KNOWLEDGE_STANDARD_VERSION] });
      let [evaluation] = await q.query<{id:string}>(
        "SELECT id FROM study_knowledge_evaluations WHERE learner_id=$1 AND user_id=$2 AND policy_version=$3 AND source_digest=$4",
        [learner, user, KNOWLEDGE_STATE_POLICY_VERSION, digest],
      );
      if (!evaluation) {
        [evaluation] = await q.query<{id:string}>(`INSERT INTO study_knowledge_evaluations(id,user_id,learner_id,policy_version,standard_version,source_digest,evidence,entries,excluded_attempts)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [randomUUID(), user, learner, KNOWLEDGE_STATE_POLICY_VERSION, CURRICULUM_KNOWLEDGE_STANDARD_VERSION, digest, JSON.stringify([...source.evidence, ...curriculum.evidence]), JSON.stringify(entries), source.excludedAttempts + curriculum.excludedAttempts]);
      }
      await q.query(`INSERT INTO study_knowledge_projections(learner_id,user_id,evaluation_id,revision) VALUES($1,$2,$3,1)
        ON CONFLICT(learner_id) DO UPDATE SET evaluation_id=EXCLUDED.evaluation_id,revision=study_knowledge_projections.revision+1,updated_at=now()
        WHERE study_knowledge_projections.evaluation_id<>EXCLUDED.evaluation_id`, [learner, user, evaluation!.id]);
      // The outbox is only a rebuild notification. Its payload cannot grant a
      // status; each source attempt is independently verified by the adapter.
      await q.query(`INSERT INTO study_knowledge_outbox_receipts(outbox_id,policy_version,user_id,learner_id,evaluation_id)
        SELECT id,$3,user_id,learner_id,$4 FROM study_lesson_outbox WHERE user_id=$1 AND learner_id=$2
        ON CONFLICT(outbox_id,policy_version) DO NOTHING`, [user, learner, KNOWLEDGE_STATE_POLICY_VERSION, evaluation!.id]);
      await q.query(`INSERT INTO study_curriculum_outbox_receipts(outbox_id,policy_version,user_id,learner_id,evaluation_id)
        SELECT id,$3,user_id,learner_id,$4 FROM study_curriculum_outbox WHERE user_id=$1 AND learner_id=$2
        ON CONFLICT(outbox_id,policy_version) DO NOTHING`, [user, learner, KNOWLEDGE_STATE_POLICY_VERSION, evaluation!.id]);
      await q.query("DELETE FROM study_knowledge_rebuild_failures WHERE user_id=$1 AND learner_id=$2", [user, learner]);
      await this.hooks.beforeCommit?.();
      return view(entries);
    }, `studyc:lessons:${user}`);
  }

  /** The read path catches up synchronously, including policy changes and source
   * removals. Never serve an old green projection when the current rebuild fails. */
  async read(user: string): Promise<KnowledgeStatusesView> {
    try { return await this.rebuild(user); }
    catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "unauthorized") throw error;
      throw new GenerationError("service_unavailable", "学习状态暂时未能汇总，请稍后重试。答题记录仍然保留。");
    }
  }

  async consumePending(limit = 2) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid knowledge rebuild batch size");
    const rows = await this.db.query<{user_id:string;learner_id:string}>(`WITH pending AS (${pendingNotifications}) SELECT o.user_id,o.learner_id,min(o.created_at) AS oldest
      FROM pending o JOIN users u ON u.id=o.user_id AND u.deleted_at IS NULL
      LEFT JOIN study_knowledge_rebuild_failures f ON f.learner_id=o.learner_id AND f.user_id=o.user_id
      WHERE f.next_attempt_at IS NULL OR f.next_attempt_at<=now()
      GROUP BY o.user_id,o.learner_id ORDER BY oldest,o.learner_id LIMIT $2`, [KNOWLEDGE_STATE_POLICY_VERSION, limit]);
    let rebuilt = 0, failed = 0;
    for (const row of rows) {
      try { await this.rebuild(row.user_id); rebuilt++; }
      catch {
        failed++;
        // Persist retry information independently of the failed transaction.
        // Do not log child answers or driver/model messages.
        await this.db.tx(async q => {
          const [owner] = await q.query("SELECT i.id FROM study_learner_identities i JOIN users u ON u.id=i.user_id AND u.deleted_at IS NULL WHERE i.id=$1 AND i.user_id=$2 FOR SHARE OF u", [row.learner_id, row.user_id]);
          if (!owner) return;
          const [pending] = await q.query(`WITH pending AS (${pendingNotifications}) SELECT id FROM pending WHERE user_id=$2 AND learner_id=$3 LIMIT 1`, [KNOWLEDGE_STATE_POLICY_VERSION, row.user_id, row.learner_id]);
          if (!pending) return;
          await q.query(`INSERT INTO study_knowledge_rebuild_failures(learner_id,user_id,attempts,next_attempt_at,error_code)
            VALUES($1,$2,1,now()+interval '30 seconds','rebuild_failed')
            ON CONFLICT(learner_id) DO UPDATE SET attempts=study_knowledge_rebuild_failures.attempts+1,
            next_attempt_at=now()+least(300,30*power(2,least(study_knowledge_rebuild_failures.attempts,4)))*interval '1 second',updated_at=now()`, [row.learner_id, row.user_id]);
        }, `studyc:lessons:${row.user_id}`);
      }
    }
    return { scanned: rows.length, rebuilt, failed };
  }
}

export function startKnowledgeEvidenceWorker(db: Db, options: { intervalMs?: number; onError?: () => void } = {}) {
  let running: Promise<unknown> | undefined, closed = false;
  const service = new KnowledgeEvaluationService(db);
  const tick = () => {
    if (closed || running) return;
    running = service.consumePending().then(result => { if (result.failed) options.onError?.(); })
      .catch(() => options.onError?.()).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, options.intervalMs ?? 4000);
  timer.unref(); tick();
  return { async stop() { closed = true; clearInterval(timer); await running; } };
}
