import { z } from "zod";
import type { Db, Queryable, Transaction } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import {
  COURSE_CONTEXT_SCHEMA_VERSION, courseContextRequestSchema,
  type CourseContextSnapshot, type CourseExposureObservation, type SavedCourseContext,
  type VerifiedAttemptContext,
} from "../openmaic/context-contracts.js";
import { COURSE_SPEC_VERSION, TEACHING_BRIEF_VERSION } from "../openmaic/course-contracts.js";
import { classifyKnowledgeEvidence } from "../teaching/knowledge-evidence.js";
import { aggregateKnowledgeEvidence, evaluateKnowledgeHistory, KNOWLEDGE_STATE_POLICY_VERSION } from "../teaching/knowledge-state.js";
import { SEGMENT_KNOWLEDGE_STANDARD_VERSION, SEGMENT_QUESTION_EVIDENCE } from "../teaching/knowledge-objectives.js";
import { CURRICULUM_KNOWLEDGE_OBJECTIVES, CURRICULUM_KNOWLEDGE_STANDARD_VERSION, curriculumTaskDefinition, curriculumTemplateId } from "../teaching/curriculum-knowledge.js";
import { courseContentHash } from "../teaching/segment-course-template.js";
import type { CoursePlan } from "../curriculum/contracts.js";
import { learnerFields, EMPTY_LEARNER_FIELDS, type LearnerFields } from "./learner.js";
import { ensureLearnerIdentity } from "./learner-identity.js";
import { requireActiveUser } from "./identity.js";
import { requireVisibleSet } from "./set-visibility.js";
import { readKnowledgeEvidence } from "./knowledge-evidence-source.js";
import { readCurriculumEvidence } from "./curriculum-evidence-source.js";

type MaterialRow = { id: string; version: number; title: string; body: string };
type CardRow = { id: string; version: number; fields: LearnerFields; source: "parent"; confirmed: boolean };
type SnapshotRow = {
  id: string; user_id: string; learner_id: string; study_set_id: string; material_id: string;
  material_version: number; schema_version: string; content_sha256: string;
  snapshot: CourseContextSnapshot; created_at: Date | string;
};
type ExposureRow = {
  id: string; session_id: string; sequence: number; step_index: number; task_id: string | null;
  kind: string; data: Record<string, unknown>; created_at: Date | string;
  question_fingerprint: string | null; graph_fingerprint: string | null;
  exposure_level: string | null; delivery_id: string | null;
};
const iso = (value: Date | string) => new Date(value).toISOString();
const missing = () => new GenerationError("not_found", "没有找到这份资料或课程上下文。");
const unavailable = () => new GenerationError("service_unavailable", "课程上下文暂时未能核对，请稍后重试。");
const hashPattern = /^[a-f0-9]{64}$/;
const hashOrNull = (value: unknown) => typeof value === "string" && hashPattern.test(value) ? value : null;
const exposureKinds = ["step_presented", "help_issued", "help_acknowledged", "answer_submitted", "adult_help_reported", "paused", "step_skipped"];
const adultTypes = ["none", "access_only", "math_hint", "answer", "unknown"] as const;

function exposureView(stream: CourseExposureObservation["stream"], row: ExposureRow): CourseExposureObservation {
  const draft = row.data.draft && typeof row.data.draft === "object" ? row.data.draft as Record<string, unknown> : null;
  const adult = row.data.adultHelp ?? draft?.adultHelp;
  const feedback = row.kind === "grading_feedback_issued";
  // Corrective feedback is issued after submission, but its visible delivery is
  // not confirmed by this event. It must not become a viewed hint or rewrite
  // the assistance frozen on the answer just submitted.
  const level = feedback ? "unknown" : row.exposure_level ?? row.data.level;
  return {
    stream, eventId: row.id, sessionId: row.session_id, stepId: row.task_id,
    sequence: row.sequence, kind: row.kind, occurredAt: iso(row.created_at),
    questionFingerprint: hashOrNull(row.question_fingerprint), graphFingerprint: hashOrNull(row.graph_fingerprint),
    deliveryId: row.delivery_id ?? (typeof row.data.deliveryId === "string" ? row.data.deliveryId : null),
    helpLevel: level === "P" || level === "E" || level === "unknown" ? level : null,
    adultHelp: adultTypes.includes(adult as typeof adultTypes[number]) ? adult as typeof adultTypes[number] : null,
    display: row.kind === "help_issued" || feedback ? "issued" : row.kind === "help_acknowledged" ? "acknowledged" : "not_applicable",
  };
}

/** Include help and presentation even without an answer. These owned events are
 * only conservative exposure signals: the separately verified evidence readers
 * remain the sole source for correctness, independence and knowledge states. */
async function readExposure(q: Queryable, user: string, learner: string): Promise<CourseContextSnapshot["exposure"]> {
  const segment = await q.query<ExposureRow>(`SELECT e.id,e.session_id,e.sequence,e.step_index,e.question_id AS task_id,e.kind,e.data,e.created_at,
    e.question_fingerprint,e.graph_fingerprint,e.exposure_level,e.delivery_id
    FROM study_lesson_events e JOIN study_lesson_sessions s ON s.id=e.session_id AND s.user_id=e.user_id AND s.learner_id=e.learner_id AND s.study_set_id=e.study_set_id
    WHERE e.user_id=$1 AND e.learner_id=$2 AND (e.exposure_level IS NOT NULL OR e.kind=ANY($3::text[])) ORDER BY e.created_at,e.session_id,e.sequence,e.id`, [user, learner, exposureKinds]);
  const curriculum = await q.query<ExposureRow & { content_snapshot: CoursePlan; content_sha256: string; step_ids: string[] }>(`SELECT e.id,e.session_id,e.sequence,e.step_index,e.step_id AS task_id,e.kind,e.data,e.created_at,
    NULL::text AS question_fingerprint,NULL::text AS graph_fingerprint,NULL::text AS exposure_level,NULL::uuid AS delivery_id,
    s.content_snapshot,s.content_sha256,s.step_ids
    FROM study_classroom_events e JOIN study_classroom_sessions s ON s.id=e.session_id AND s.user_id=e.user_id
    WHERE e.user_id=$1 AND s.learner_id=$2 AND e.kind=ANY($3::text[]) ORDER BY e.created_at,e.session_id,e.sequence,e.id`, [user, learner, exposureKinds]);
  const facts = segment.map(row => exposureView("segment", row));
  for (const row of curriculum) {
    const view = exposureView("curriculum", row);
    try {
      if (row.step_ids[row.step_index] !== row.task_id || courseContentHash(row.content_snapshot) !== row.content_sha256) throw Error("invalid_frozen_exposure");
      const template = curriculumTemplateId(row.content_snapshot);
      const step = row.content_snapshot.steps.find(item => item.id === row.task_id);
      const task = template && step ? curriculumTaskDefinition(row.content_snapshot, template, step.teachesStepId ?? step.id) : null;
      view.questionFingerprint = task?.questionFingerprint ?? null;
    } catch { /* Unverified events cannot grant unseen/independent eligibility. */ }
    facts.push(view);
  }
  facts.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.sessionId.localeCompare(b.sessionId) || a.sequence - b.sequence || a.eventId.localeCompare(b.eventId));
  return {
    authority: "conservative_owned_events", sourceDigest: courseContentHash(facts), eventCount: facts.length,
    recentEvents: facts.slice(-100), truncated: facts.length > 100,
    seenQuestionFingerprints: [...new Set(facts.flatMap(item => item.questionFingerprint ? [item.questionFingerprint] : []))].sort(),
    seenGraphFingerprints: [...new Set(facts.flatMap(item => item.graphFingerprint ? [item.graphFingerprint] : []))].sort(),
  };
}

/** Shared server-only evidence reader for owned material and reviewed market contexts. */
export async function readOwnedCourseKnowledge(q: Queryable, user: string, learner: string): Promise<CourseContextSnapshot["knowledge"]> {
  const source = await readKnowledgeEvidence(q, user, learner);
  const curriculum = await readCurriculumEvidence(q, user, learner);
  const entries = [...aggregateKnowledgeEvidence(source.evidence), ...CURRICULUM_KNOWLEDGE_OBJECTIVES.map(objective => evaluateKnowledgeHistory(objective, curriculum.histories[objective.knowledgeId] ?? []))];
  const attempts = new Map<string, VerifiedAttemptContext>();
  const orderedSegment = [...source.evidence].sort((a, b) => a.source.submittedAt.localeCompare(b.source.submittedAt) || a.source.attemptId.localeCompare(b.source.attemptId));
  const freshAttempts = new Map<string, boolean>(), seenQuestions = new Set<string>(), seenGraphs = new Set<string>();
  for (const item of orderedSegment) {
    const eligibility = classifyKnowledgeEvidence(item);
    let attempt = attempts.get(item.source.attemptId);
    if (!attempt) {
      // Match aggregateKnowledgeEvidence's cross-attempt freshness, not merely
      // the classification of one isolated check.
      const fresh = !seenQuestions.has(item.source.questionFingerprint) && (item.source.graphFingerprint === null || !seenGraphs.has(item.source.graphFingerprint));
      freshAttempts.set(item.source.attemptId, fresh);
      seenQuestions.add(item.source.questionFingerprint);
      if (item.source.graphFingerprint) seenGraphs.add(item.source.graphFingerprint);
      attempt = { stream: "segment", attemptId: item.source.attemptId, sessionId: item.source.sessionId,
        taskId: item.source.questionId, submittedAt: item.source.submittedAt, answer: null, observations: [] };
      attempts.set(attempt.attemptId, attempt);
    }
    const fresh = freshAttempts.get(item.source.attemptId)!;
    attempt.observations.push({ knowledgeId: item.knowledgeId, criterionId: item.criterionId, outcome: eligibility.outcome,
      use: SEGMENT_QUESTION_EVIDENCE[item.source.questionId].checks[item.check]!.use as "scored" | "supporting" | "ungraded",
      observed: eligibility.observed, independent: eligibility.independent && fresh, helpLevel: eligibility.helpLevel,
      exclusionReasons: [...eligibility.reasons, ...(!fresh ? ["repeated_task"] : [])] });
  }
  if (attempts.size) {
    const answers = await q.query<{ id: string; response: unknown }>(`SELECT a.id,a.response FROM study_lesson_attempts a
      JOIN study_lesson_sessions s ON s.id=a.session_id AND s.user_id=a.user_id AND s.study_set_id=a.study_set_id
      WHERE a.user_id=$1 AND s.learner_id=$2 AND a.id=ANY($3::uuid[])`, [user, learner, [...attempts.keys()]]);
    for (const answer of answers) attempts.get(answer.id)!.answer = answer.response;
    if (answers.length !== attempts.size) throw unavailable();
  }
  for (const raw of curriculum.evidence) {
    // This is the typed output of the existing owned-source regrader, never an
    // input supplied by the browser or an Agent.
    const item = raw as {
      knowledgeId: string; criterionId: string; response: unknown; helpLevel: "I" | "P" | "E" | "unknown";
      source: { attemptId: string; sessionId: string; stepId: string; submittedAt: string };
      history: { observations: { use: "scored" | "supporting" | "ungraded"; outcome: string; observed: boolean; independent: boolean }[]; exclusionReasons: string[] };
    };
    attempts.set(item.source.attemptId, {
      stream: "curriculum", attemptId: item.source.attemptId, sessionId: item.source.sessionId, taskId: item.source.stepId,
      submittedAt: item.source.submittedAt, answer: item.response,
      observations: item.history.observations.map(observation => ({ knowledgeId: item.knowledgeId, criterionId: item.criterionId,
        ...observation, helpLevel: item.helpLevel, exclusionReasons: item.history.exclusionReasons })),
    });
  }
  const ordered = [...attempts.values()].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.attemptId.localeCompare(b.attemptId));
  const standardVersions = [SEGMENT_KNOWLEDGE_STANDARD_VERSION, CURRICULUM_KNOWLEDGE_STANDARD_VERSION];
  return { authority: "learning_evidence", policyVersion: KNOWLEDGE_STATE_POLICY_VERSION, standardVersions,
    sourceDigest: courseContentHash({ source: source.sourceDigest, curriculum: curriculum.sourceDigest, policy: KNOWLEDGE_STATE_POLICY_VERSION, standards: standardVersions }),
    entries, excludedAttempts: source.excludedAttempts + curriculum.excludedAttempts,
    verifiedAttemptCount: ordered.length, recentVerifiedAttempts: ordered.slice(-40), recentAttemptsTruncated: ordered.length > 40 };
}

function saved(row: SnapshotRow): SavedCourseContext {
  const snapshot = row.snapshot;
  if (row.schema_version !== COURSE_CONTEXT_SCHEMA_VERSION || snapshot?.schemaVersion !== row.schema_version || snapshot.visibility !== "server_private"
    || snapshot.ownerId !== row.user_id || snapshot.learner?.id !== row.learner_id || snapshot.material?.studySetId !== row.study_set_id
    || snapshot.material.id !== row.material_id || snapshot.material.version !== row.material_version || courseContentHash(snapshot) !== row.content_sha256) throw unavailable();
  return { id: row.id, sha256: row.content_sha256, createdAt: iso(row.created_at), snapshot };
}

/** Server-only artifact service. It creates no course, generation job, score or
 * knowledge projection. Source deletion follows existing material lifecycle. */
export class OpenMaicCourseContextService {
  constructor(private readonly db: Db) {}

  async create(user: string, raw: unknown): Promise<SavedCourseContext> {
    z.uuid().parse(user);
    const input = courseContextRequestSchema.parse(raw);
    // Different writers use different advisory locks. MVCC must freeze learner,
    // source and both evidence streams together; a lessons-only lock cannot.
    for (let retry = 0; ; retry++) {
      try {
        return await this.db.tx(async q => {
          await q.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          await requireVisibleSet(q, user, input.studySetId);
          const [material] = await q.query<MaterialRow>("SELECT id,version,title,body FROM study_materials WHERE id=$1 AND user_id=$2 AND study_set_id=$3 FOR SHARE", [input.materialId, user, input.studySetId]);
          if (!material) throw missing();
          if (material.version !== input.materialVersion || courseContentHash(material.body) !== input.sourceSha256) throw new GenerationError("version_conflict", "资料已经更新，请重新准备课程上下文。");
          const [version] = await q.query<{ title: string; body: string }>("SELECT title,body FROM study_material_versions WHERE material_id=$1 AND version=$2 AND user_id=$3 AND study_set_id=$4", [material.id, material.version, user, input.studySetId]);
          if (!version || version.body !== material.body || version.title !== material.title) throw unavailable();
          const learnerId = await ensureLearnerIdentity(q, user);
          const [card] = await q.query<CardRow>("SELECT id,version,fields,source,confirmed FROM study_learners WHERE user_id=$1", [user]);
          if (card && card.id !== learnerId) throw unavailable();
          if (card) {
            const [history] = await q.query<CardRow>("SELECT learner_id AS id,version,fields,source,confirmed FROM study_learner_card_versions WHERE learner_id=$1 AND user_id=$2 AND version=$3", [learnerId, user, card.version]);
            if (!history || courseContentHash(history) !== courseContentHash(card)) throw unavailable();
          }
          const fields = card ? learnerFields.parse(card.fields) : { ...EMPTY_LEARNER_FIELDS };
          const files = await this.sourceFiles(q, user, input.studySetId, material.id, material.version);
          const snapshot: CourseContextSnapshot = {
            schemaVersion: COURSE_CONTEXT_SCHEMA_VERSION, visibility: "server_private", ownerId: user,
            contracts: { courseSpecVersion: COURSE_SPEC_VERSION, teachingBriefVersion: TEACHING_BRIEF_VERSION },
            learner: { id: learnerId, cardVersion: card?.version ?? null, source: card?.source ?? null, confirmed: card?.confirmed ?? false, fields,
              cardSha256: courseContentHash({ version: card?.version ?? null, fields, source: card?.source ?? null, confirmed: card?.confirmed ?? false }) },
            material: { studySetId: input.studySetId, id: material.id, version: material.version, title: material.title, body: material.body,
              sourceSha256: input.sourceSha256, geometryStatus: "unverified", childExposure: "unknown", sourceFiles: files },
            knowledge: await readOwnedCourseKnowledge(q, user, learnerId), exposure: await readExposure(q, user, learnerId),
          };
          const digest = courseContentHash(snapshot);
          await q.query(`INSERT INTO study_course_context_snapshots(user_id,learner_id,study_set_id,material_id,material_version,schema_version,content_sha256,snapshot)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,content_sha256) DO NOTHING`, [user, learnerId, input.studySetId, material.id, material.version, COURSE_CONTEXT_SCHEMA_VERSION, digest, JSON.stringify(snapshot)]);
          const [row] = await q.query<SnapshotRow>("SELECT * FROM study_course_context_snapshots WHERE user_id=$1 AND content_sha256=$2", [user, digest]);
          // A concurrent transaction may have won the unique key outside this
          // RR snapshot. Retry from a fresh transaction, never return half-data.
          if (!row) throw Object.assign(new Error("context_snapshot_retry"), { code: "40001" });
          return saved(row);
        });
      } catch (error) {
        if (retry < 2 && typeof error === "object" && error !== null && "code" in error && error.code === "40001") continue;
        throw error;
      }
    }
  }

  async get(user: string, id: string): Promise<SavedCourseContext> {
    z.uuid().parse(user); z.uuid().parse(id);
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const [row] = await q.query<SnapshotRow>("SELECT * FROM study_course_context_snapshots WHERE id=$1 AND user_id=$2", [id, user]);
      if (!row) throw missing();
      await requireVisibleSet(q, user, row.study_set_id);
      return saved(row);
    });
  }

  private async sourceFiles(q: Transaction, user: string, set: string, material: string, version: number): Promise<CourseContextSnapshot["material"]["sourceFiles"]> {
    const rows = await q.query<{ id: string; content_sha256: string }>("SELECT id,content_sha256 FROM study_source_files WHERE user_id=$1 AND study_set_id=$2 AND material_id=$3 AND status='ready' ORDER BY id", [user, set, material]);
    const files: CourseContextSnapshot["material"]["sourceFiles"] = [];
    for (const file of rows) {
      const pages = await q.query<{ page_number: number; char_start: number; char_end: number }>("SELECT page_number,char_start,char_end FROM study_source_pages WHERE source_file_id=$1 AND user_id=$2 ORDER BY page_number", [file.id, user]);
      files.push({ id: file.id, sha256: file.content_sha256, extractedMaterialVersion: 1, mapsCurrentVersion: version === 1,
        pages: pages.map(page => ({ pageNumber: page.page_number, start: page.char_start, end: page.char_end })) });
    }
    return files;
  }
}
