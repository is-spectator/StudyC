import { z } from "zod";
import { reviewedStepNames } from "../market-courses/session-contracts.js";

/** Independent rollout switches. Neither evaluating the rules nor enabling a
 * switch registers a route, starts a job, or grants consent to follow up. */
export function paFeatures(env: NodeJS.ProcessEnv = process.env) {
  return Object.freeze({
    today: env.PA_TODAY === "true",
    lesson: env.PA_LESSON === "true",
    followup: env.PA_FOLLOWUP === "true",
    homeTest: env.PA_HOME_TEST === "true",
  });
}

export const PA_RULES_VERSION = "pa.bottles.v1" as const;
export const PA_TRANSFER_STEP = "fraction-bottles:transfer" as const;
const positive = z.int().positive();
const check = z.enum(["correct", "incorrect"]);
const attemptSchema = z.strictObject({
  attemptId: z.uuid(), sequence: positive, draftRevision: positive,
  representation: check, value: check,
  helpLevel: z.enum(["I", "P", "E", "unknown"]),
  adultHelp: z.enum(["none", "access_only", "math_hint", "answer", "unknown"]),
}).refine(a => {
  if (a.adultHelp === "answer") return a.helpLevel === "E";
  if (a.adultHelp === "math_hint") return a.helpLevel === "E" || a.helpLevel === "P";
  return a.adultHelp !== "unknown" || a.helpLevel !== "I";
});
export type PaAttempt = z.infer<typeof attemptSchema>;

/** Internal evidence only. Never parse this from an HTTP request or send it to a client. */
export const paEvidenceSchema = z.strictObject({
  schemaVersion: z.literal(PA_RULES_VERSION),
  userId: z.uuid(), learnerId: z.uuid(), sessionId: z.uuid(), sessionVersion: positive,
  courseId: z.literal("fraction-bottles"), courseVersion: z.literal(1),
  step: z.enum(reviewedStepNames).nullable(), draftRevision: z.int().nonnegative(), lastSequence: positive,
  status: z.enum(["active", "paused", "completed"]),
  completion: z.enum(["reached_report", "child_finished"]).nullable(),
  completedAt: z.iso.datetime().nullable(),
  practiceActive: z.boolean(), pendingHelp: z.boolean(),
  transfer: z.strictObject({ stepId: z.literal(PA_TRANSFER_STEP), attempts: z.array(attemptSchema).max(50) }),
}).refine(e => {
  const completed = e.status === "completed", attempts = e.transfer.attempts;
  if (completed !== (e.completion !== null) || completed !== (e.completedAt !== null)
    || completed !== (e.step === null) || (e.practiceActive && e.step !== "transfer")) return false;
  if (e.step !== "transfer" && e.step !== "report" && !completed && attempts.length) return false;
  const latest = attempts.at(-1);
  if ((e.completion === "reached_report" || e.step === "report")
    && (latest?.representation !== "correct" || latest.value !== "correct")) return false;
  if (e.completion === "reached_report" && e.pendingHelp) return false;
  if (e.step === "transfer" && latest && e.draftRevision < latest.draftRevision) return false;
  return new Set(attempts.map(a => a.attemptId)).size === attempts.length
    && attempts.every((a, i) => a.sequence <= e.lastSequence && (!i ||
      a.sequence > attempts[i - 1]!.sequence && a.draftRevision > attempts[i - 1]!.draftRevision));
});
export type PaEvidence = z.infer<typeof paEvidenceSchema>;

const actionReasons = {
  resume: ["paused", "in_progress", "practice_active", "pending_help", "no_submission", "draft_changed"],
  unit_strip: ["representation_incorrect"],
  offer_lesson: ["value_incorrect"],
  continue: ["transfer_correct"],
  view_report: ["child_finished", "independent_correct"],
  review_candidate: ["first_incorrect", "assisted_correct", "help_unknown"],
} as const;
type Action = keyof typeof actionReasons;
type Reason = typeof actionReasons[Action][number];

export const paDecisionSchema = z.strictObject({
  schemaVersion: z.literal(PA_RULES_VERSION),
  action: z.enum(Object.keys(actionReasons) as Action[]),
  reasonCode: z.enum(Object.values(actionReasons).flat()),
  evidenceId: z.uuid().nullable(),
  needsReview: z.boolean(),
  pilotCandidate: z.boolean(),
}).refine(d => (actionReasons[d.action] as readonly Reason[]).includes(d.reasonCode)
  && (d.evidenceId === null) === (d.action === "resume" || d.reasonCode === "child_finished")
  && d.needsReview === (d.action === "review_candidate")
  && d.pilotCandidate === (d.needsReview && d.reasonCode !== "help_unknown"));
export type PaDecision = z.infer<typeof paDecisionSchema>;

/** Pure classroom policy. A candidate still requires consent, current epoch,
 * first eligible completion and a reserved unseen item before enrollment. */
export function decidePaClassroom(input: PaEvidence): PaDecision {
  const evidence = paEvidenceSchema.parse(input);
  const attempts = evidence.transfer.attempts, first = attempts[0], latest = attempts.at(-1);
  function decision<A extends Action>(action: A, reasonCode: typeof actionReasons[A][number], source?: PaAttempt): PaDecision {
    const needsReview = action === "review_candidate";
    return paDecisionSchema.parse({
      schemaVersion: PA_RULES_VERSION, action, reasonCode, evidenceId: source?.attemptId ?? null,
      needsReview, pilotCandidate: needsReview && reasonCode !== "help_unknown",
    });
  }
  if (evidence.completion === "child_finished") return decision("view_report", "child_finished");
  if (evidence.completion === "reached_report" && first) {
    if (first.representation === "incorrect" || first.value === "incorrect")
      return decision("review_candidate", "first_incorrect", first);
    if (first.helpLevel === "unknown") return decision("review_candidate", "help_unknown", first);
    if (first.helpLevel !== "I") return decision("review_candidate", "assisted_correct", first);
    return decision("view_report", "independent_correct", first);
  }
  if (evidence.status === "paused") return decision("resume", "paused");
  if (evidence.practiceActive) return decision("resume", "practice_active");
  if (evidence.pendingHelp) return decision("resume", "pending_help");
  if (evidence.step !== "transfer") return decision("resume", "in_progress");
  if (!latest) return decision("resume", "no_submission");
  if (latest.representation === "incorrect") return decision("unit_strip", "representation_incorrect", latest);
  if (latest.value === "incorrect") return decision("offer_lesson", "value_incorrect", latest);
  // The native classroom only accepts "next" for the exact submitted revision.
  if (latest.draftRevision !== evidence.draftRevision) return decision("resume", "draft_changed");
  return decision("continue", "transfer_correct", latest);
}
