import { isPinnedMarketSource } from "../market-courses/catalogue.js";
import { gradeFractionTask } from "../market-courses/grader.js";
import { readPractice } from "../market-courses/practice.js";
import { REVIEWED_CLASSROOM_VERSION, reviewedStepNames } from "../market-courses/session-contracts.js";
import type { ReviewedAttemptRow, ReviewedEventRow, ReviewedSessionRow } from "../services/reviewed-market-classrooms.js";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { PA_RULES_VERSION, PA_TRANSFER_STEP, paEvidenceSchema, type PaEvidence } from "./rules.js";

/**
 * Input comes only from the ownership- and snapshot-verified row()/facts().
 * Reject gaps and mismatched joins rather than turning a correction into a
 * first answer. The original attempts table does not include dynamic practice.
 */
export function projectPaEvidence(
  row: ReviewedSessionRow, events: ReviewedEventRow[], attempts: ReviewedAttemptRow[], pendingHelp: boolean,
): PaEvidence | null {
  const { source, release, schemaVersion } = row.content_snapshot;
  if (schemaVersion !== REVIEWED_CLASSROOM_VERSION || source.courseId !== "fraction-bottles"
    || source.version !== 1 || source.releaseId !== "fraction-bottles-v1" || !isPinnedMarketSource(source)) return null;
  const task = release.tasks.find(t => t.id === "transfer");
  if (task?.kind !== "formula_fraction" || task.mathOperation !== "divide") return null;

  // facts() orders by sequence, including events that share a database timestamp.
  const start = events[0], last = events.at(-1);
  if (start?.kind !== "started" || start.data.runtime !== schemaVersion || !last
    || !start.data.source || courseContentHash(start.data.source) !== courseContentHash(source)
    || events.some((e, i) => e.sequence !== i + 1 || e.kind === "completed" && e !== last)) return null;

  let completion: PaEvidence["completion"] = null;
  const step = reviewedStepNames[row.step_index] ?? null;
  if (row.status === "completed") {
    const reason = last.data.reason;
    if (last.kind !== "completed" || last.step_id !== "fraction-bottles:report"
      || (reason !== "reached_report" && reason !== "child_finished")) return null;
    const prior = events.at(-2);
    if (reason === "reached_report"
      ? prior?.kind !== "step_advanced" || prior.step_id !== last.step_id
      : prior?.kind !== "finished_by_child") return null;
    completion = reason;
  } else if (last.kind === "completed") return null;

  // finish can jump to the end without presenting any remaining step.
  const presented = events.filter(e => e.kind === "step_presented");
  if (!presented.length || presented.some((e, i) => e.step_id !== row.step_ids[i] || e.data.runtime !== schemaVersion)
    || (completion !== "child_finished" && presented.length !== Math.min(row.step_index + 1, reviewedStepNames.length))) return null;

  const transfer = new Map(attempts.filter(a => a.step_id === PA_TRANSFER_STEP).map(a => [a.id, a]));
  const submissions = events.filter(e => e.step_id === PA_TRANSFER_STEP && e.kind === "answer_submitted");
  if (transfer.size !== submissions.length) return null;
  const transferStart = presented.find(e => e.step_id === PA_TRANSFER_STEP);
  const report = presented.find(e => e.step_id === "fraction-bottles:report");
  const evidence = [];
  for (const [index, event] of submissions.entries()) {
    if (!transferStart || event.sequence <= transferStart.sequence || report && event.sequence >= report.sequence) return null;
    const data = event.data, attempt = typeof data.attemptId === "string" && transfer.get(data.attemptId);
    if (!attempt || data.number !== index + 1 || attempt.number !== data.number
      || data.helpLevel !== attempt.help_level || data.evidenceVersion !== schemaVersion) return null;
    const verified = gradeFractionTask(task, attempt.response);
    if (!verified.recordAttempt || verified.taskFingerprint !== data.taskFingerprint
      || verified.variationFingerprint !== data.variationFingerprint
      || courseContentHash(verified) !== courseContentHash(attempt.grade)) return null;
    evidence.push({
      attemptId: attempt.id, sequence: event.sequence, draftRevision: data.draftRevision,
      representation: verified.checks.representation, value: verified.checks.value,
      helpLevel: attempt.help_level, adultHelp: data.adultHelp,
    });
  }

  const parsed = paEvidenceSchema.safeParse({
    schemaVersion: PA_RULES_VERSION,
    userId: row.user_id, learnerId: row.learner_id, sessionId: row.id, sessionVersion: row.version,
    courseId: row.course_id, courseVersion: row.course_version, step, draftRevision: row.draft.revision, lastSequence: last.sequence,
    status: row.status, completion, completedAt: row.completed_at && new Date(row.completed_at).toISOString(),
    practiceActive: step === "transfer" && readPractice(events, PA_TRANSFER_STEP) !== null, pendingHelp,
    transfer: { stepId: PA_TRANSFER_STEP, attempts: evidence },
  });
  return parsed.success ? parsed.data : null;
}
