import { z } from "zod";
import type { Queryable } from "../db/db.js";
import { evidenceHelpSchema, knowledgeEvidenceSchema, type KnowledgeEvidence } from "../teaching/knowledge-evidence.js";
import { SEGMENT_KNOWLEDGE_STANDARD_VERSION, SEGMENT_QUESTION_EVIDENCE, type SegmentCheck } from "../teaching/knowledge-objectives.js";
import { assessLessonAnswer, lessonDraftSchema } from "../teaching/lesson-assessment.js";
import { courseContentHash, reviewedSegmentCourse, studentStep, validateReviewedCourse, type ReviewedCourseTemplate } from "../teaching/segment-course-template.js";
import { createSegmentLessonPack, type QID, type SegmentLessonStep } from "../teaching/segment-lesson-pack.js";
import { createAdaptiveSegmentPack, type AdaptivePlan } from "../teaching/adaptive-segment-course.js";

/** These are new evaluations of frozen responses, not a claim about the grader
 * that originally produced a historical checks blob. Bump when replay changes. */
export const KNOWLEDGE_EVIDENCE_ADAPTER_VERSION = "ks-002.segment-source.v1";
const uuid = z.string().uuid();
type SourceAttempt = {
  id: string; user_id: string; study_set_id: string; session_id: string; step_index: number; question_id: QID;
  number: number; response: unknown; help_snapshot: unknown; checks: unknown; analysis: unknown;
  question_fingerprint: string; graph_fingerprint: string | null; submitted_at: Date | string;
  learner_id: string; course_id: string; course_version: number; learner_card_version: number;
  mainline: QID[]; context_question_id: "I01" | "I02";
  content_snapshot: ReviewedCourseTemplate; content_sha256: string;
  pack_snapshot: Record<QID, SegmentLessonStep>; pack_sha256: string;
  version_content: ReviewedCourseTemplate; version_sha256: string;
  adaptation_snapshot: unknown; adaptation_sha256: string | null;
};
type SourceEvent = {
  id: string; user_id: string; learner_id: string; study_set_id: string; session_id: string;
  sequence: number; step_index: number; question_id: string | null; kind: string;
  data: Record<string, unknown>; question_fingerprint: string; graph_fingerprint: string | null;
  exposure_level: "seen" | "P" | "E" | "unknown" | null; delivery_id: string | null; created_at: Date | string;
};
const iso = (value: Date | string) => new Date(value).toISOString();
const same = (a: unknown, b: unknown) => courseContentHash(a) === courseContentHash(b);
const canonicalCourse = reviewedSegmentCourse();

function verifySource(row: SourceAttempt, events: SourceEvent[]) {
  if (!Object.hasOwn(SEGMENT_QUESTION_EVIDENCE, row.question_id)
    || !Array.isArray(row.mainline) || row.mainline[row.step_index] !== row.question_id
    || !Number.isInteger(row.number) || row.number < 1
    || !["I01", "I02"].includes(row.context_question_id)) throw Error("source_question_mismatch");
  if (courseContentHash(row.content_snapshot) !== row.content_sha256
    || courseContentHash(row.pack_snapshot) !== row.pack_sha256
    || courseContentHash(row.version_content) !== row.version_sha256
    || (row.adaptation_snapshot !== null && courseContentHash(row.adaptation_snapshot) !== row.adaptation_sha256)) throw Error("source_snapshot_mismatch");
  validateReviewedCourse(row.content_snapshot);
  validateReviewedCourse(row.version_content);
  // Standard sessions freeze their exact course version. Adaptation is the
  // only registered path allowed to change wording/presentation at start.
  if (row.adaptation_snapshot === null && row.content_sha256 !== row.version_sha256) throw Error("source_course_version_unlinked");
  const step = studentStep(row.content_snapshot, row.question_id)!, versionStep = studentStep(row.version_content, row.question_id)!, canonical = studentStep(canonicalCourse, row.question_id)!;
  // v1's endpoint and sum graders have fixed mathematical targets. Adaptive
  // wording/presentation is allowed; changed labels, geometry or scaffolds need
  // a separately registered question version and cannot silently use this one.
  if (!same(step.graph, canonical.graph) || !same(step.scaffold, canonical.scaffold)
    || step.usesPreviousGraph !== canonical.usesPreviousGraph) throw Error("source_question_version_unknown");
  if (!same(versionStep.graph, canonical.graph) || !same(versionStep.scaffold, canonical.scaffold)
    || versionStep.usesPreviousGraph !== canonical.usesPreviousGraph) throw Error("source_course_mathematics_unknown");
  const mapping = SEGMENT_QUESTION_EVIDENCE[row.question_id], pack = row.pack_snapshot[row.question_id];
  const plan = row.adaptation_snapshot as AdaptivePlan | null;
  if (plan && (!same(plan, row.content_snapshot.adaptivePlan) || !same(plan.selectedSteps, row.mainline)
    || plan.contextQuestionId !== row.context_question_id)) throw Error("source_adaptation_mismatch");
  const expectedPack = plan ? createAdaptiveSegmentPack(plan.teachingVariant, row.context_question_id) : createSegmentLessonPack(row.context_question_id);
  if (!pack || pack.responseKind !== mapping.responseKind || !same(row.pack_snapshot, expectedPack)) throw Error("source_pack_version_unknown");
  const contextStep = step.usesPreviousGraph ? studentStep(row.content_snapshot, row.context_question_id)! : null;
  if (contextStep && !same(contextStep.graph, studentStep(canonicalCourse, row.context_question_id)!.graph)) throw Error("source_context_version_unknown");
  if (contextStep && !same(studentStep(row.version_content, row.context_question_id)!.graph, studentStep(canonicalCourse, row.context_question_id)!.graph)) throw Error("source_course_context_unknown");
  const graph = contextStep?.graph ?? step.graph;
  const graphFingerprint = graph ? courseContentHash({ orientation: graph.orientation, offsets: graph.positions.map(position => position.offset) }) : null;
  const questionFingerprint = courseContentHash({ prompt: step.prompt, responseKind: pack.responseKind, graphHash: graphFingerprint });
  if (graphFingerprint !== row.graph_fingerprint || questionFingerprint !== row.question_fingerprint) throw Error("source_fingerprint_mismatch");
  const response = lessonDraftSchema.parse(row.response), help = evidenceHelpSchema.parse(row.help_snapshot);
  if (help.adultHelp !== response.adultHelp) throw Error("source_adult_help_mismatch");
  const submitted = events.filter(event => event.session_id === row.session_id && event.kind === "answer_submitted" && event.data.attemptId === row.id);
  if (submitted.length !== 1) throw Error("source_submission_event_missing");
  const event = submitted[0]!;
  if (event.step_index !== row.step_index || event.question_id !== row.question_id || event.data.number !== row.number
    || event.data.first !== (row.number === 1) || event.data.adultHelp !== response.adultHelp
    || event.question_fingerprint !== questionFingerprint || event.graph_fingerprint !== graphFingerprint
    || iso(event.created_at) !== iso(row.submitted_at)) throw Error("source_submission_event_mismatch");
  const currentBefore = events.filter(e => e.session_id === row.session_id && e.step_index === row.step_index && e.sequence < event.sequence);
  if (!currentBefore.some(e => e.kind === "step_presented" && e.question_id === row.question_id && e.question_fingerprint === questionFingerprint && e.graph_fingerprint === graphFingerprint)) throw Error("source_presentation_missing");
  if (pack.instruction && !currentBefore.some(e => e.kind === "help_acknowledged" && e.data.helpId === pack.instruction!.id && e.exposure_level === pack.instruction!.level)) throw Error("source_instruction_context_missing");

  // Add conservative lower bounds from the append-only context. Never upgrade
  // a snapshot's uncertainty because a hint was acknowledged only afterwards.
  const before = events.filter(e => e.session_id === row.session_id ? e.sequence < event.sequence : new Date(e.created_at).getTime() <= new Date(row.submitted_at).getTime());
  const prior = before.filter(e => !(e.session_id === row.session_id && e.step_index === row.step_index)
    && (e.question_fingerprint === questionFingerprint || graphFingerprint !== null && e.graph_fingerprint === graphFingerprint));
  const context = [...currentBefore, ...prior];
  const levels = context.flatMap(e => {
    if (e.kind === "help_issued") {
      const acknowledgement = before.find(ack => ack.kind === "help_acknowledged" && ack.delivery_id !== null && ack.delivery_id === e.delivery_id);
      return [acknowledgement?.exposure_level ?? "unknown"];
    }
    const adult = e.data.adultHelp ?? (typeof e.data.draft === "object" && e.data.draft !== null ? (e.data.draft as Record<string, unknown>).adultHelp : null);
    return [e.exposure_level, adult === "answer" ? "E" : adult === "math_hint" ? "P" : adult === "unknown" ? "unknown" : null].filter(Boolean);
  });
  const priorExposed = prior.filter(e => e.exposure_level !== null || ["answer_submitted", "adult_help_reported"].includes(e.kind));
  const knownAnswer = levels.includes("E") || pack.instruction?.level === "E";
  const uncertain = levels.includes("unknown");
  const knownHint = levels.includes("P") || pack.intrinsicHelp === "P";
  const level = [help.independence, help.acknowledgedLevel, help.priorExposureLevel];
  help.independence = knownAnswer || level.includes("E") ? "E" : uncertain || level.includes("unknown") ? "unknown" : knownHint || level.includes("P") ? "P" : help.independence;
  help.priorQuestionSeen ||= priorExposed.some(e => e.question_fingerprint === questionFingerprint);
  help.priorGraphSeen ||= graphFingerprint !== null && priorExposed.some(e => e.graph_fingerprint === graphFingerprint);
  if (priorExposed.length && help.priorExposureLevel === "none") help.priorExposureLevel = "seen";
  return { response, help, graph, mapping, pack };
}

/** Read inside the caller's transaction/learner lock. Only server-owned raw
 * segment classroom records are accepted; browser/parent/Agent labels and
 * course-market attempts are deliberately outside this adapter's scope. */
export async function readKnowledgeEvidence(q: Queryable, user: string, learnerId: string): Promise<{ evidence: KnowledgeEvidence[]; excludedAttempts: number; sourceDigest: string }> {
  uuid.parse(user); uuid.parse(learnerId);
  const rows = await q.query<SourceAttempt>(`SELECT a.*,s.learner_id,s.course_id,s.course_version,s.learner_card_version,
    s.mainline,s.context_question_id,s.content_snapshot,s.content_sha256,s.pack_snapshot,s.pack_sha256,s.adaptation_snapshot,s.adaptation_sha256,
    v.content_snapshot AS version_content,v.content_sha256 AS version_sha256
    FROM study_lesson_attempts a
    JOIN study_lesson_sessions s ON s.id=a.session_id AND s.user_id=a.user_id AND s.study_set_id=a.study_set_id
    JOIN study_courses c ON c.id=s.course_id AND c.user_id=s.user_id AND c.study_set_id=s.study_set_id AND c.learner_id=s.learner_id AND c.learner_card_version=s.learner_card_version
    JOIN study_course_versions v ON v.course_id=s.course_id AND v.version=s.course_version AND v.user_id=s.user_id AND v.study_set_id=s.study_set_id
    JOIN study_learner_identities i ON i.id=s.learner_id AND i.user_id=s.user_id
    WHERE s.user_id=$1 AND s.learner_id=$2 ORDER BY a.submitted_at,a.session_id,a.step_index,a.number,a.id`, [user, learnerId]);
  const events = await q.query<SourceEvent>(`SELECT e.* FROM study_lesson_events e
    JOIN study_lesson_sessions s ON s.id=e.session_id AND s.user_id=e.user_id AND s.study_set_id=e.study_set_id AND s.learner_id=e.learner_id
    JOIN study_learner_identities i ON i.id=s.learner_id AND i.user_id=s.user_id
    WHERE s.user_id=$1 AND s.learner_id=$2 ORDER BY e.created_at,e.session_id,e.sequence,e.id`, [user, learnerId]);
  const evidence: KnowledgeEvidence[] = [];
  let excludedAttempts = 0;
  for (const row of rows) {
    try {
      const { response, help, graph, mapping, pack } = verifySource(row, events);
      const checks = assessLessonAnswer(row.question_id, pack.responseKind, graph, response).checks;
      const converted: KnowledgeEvidence[] = [];
      for (const check of Object.keys(checks) as SegmentCheck[]) {
        const target = mapping.checks[check];
        if (!target || target.use === "excluded") continue;
        converted.push(knowledgeEvidenceSchema.parse({
          schemaVersion: 1, standardVersion: SEGMENT_KNOWLEDGE_STANDARD_VERSION, userId: user, learnerId,
          knowledgeId: target.knowledgeId, criterionId: target.criterionId, check, checks,
          grader: "segment-rules.v1", quality: "valid", help,
          source: {
            kind: "segment_lesson_attempt", attemptId: row.id, attemptNumber: row.number,
            sessionId: row.session_id, courseId: row.course_id, courseVersion: row.course_version,
            questionId: row.question_id, questionVersion: 1, contextQuestionId: mapping.contextQuestionIds.length ? row.context_question_id : null,
            courseContentSha256: row.content_sha256, questionFingerprint: row.question_fingerprint, graphFingerprint: row.graph_fingerprint,
            submittedPairCount: response.pairs.length, submittedAt: iso(row.submitted_at),
          },
        }));
      }
      evidence.push(...converted);
    } catch {
      // One unverifiable historical record must neither certify ability nor
      // prevent other valid observations from being projected.
      excludedAttempts++;
    }
  }
  return { evidence, excludedAttempts, sourceDigest: courseContentHash({
    adapterVersion: KNOWLEDGE_EVIDENCE_ADAPTER_VERSION, user, learnerId,
    // JSON conversion normalizes Date objects; the source digest includes the
    // original checks as well as the new replay inputs without changing either.
    sources: JSON.parse(JSON.stringify(rows)), events: JSON.parse(JSON.stringify(events)),
  }) };
}
