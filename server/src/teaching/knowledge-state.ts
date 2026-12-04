import { classifyKnowledgeEvidence, knowledgeEvidenceSchema, type EvidenceOutcome, type KnowledgeEvidence } from "./knowledge-evidence.js";
import { SEGMENT_KNOWLEDGE_OBJECTIVES, SEGMENT_QUESTION_EVIDENCE, type KnowledgeObjectiveDefinition } from "./knowledge-objectives.js";

/** Product trial policy, not a psychometrically calibrated mastery score.
 * KS-004 registers new standards but retains this unchanged decision policy. */
export const KNOWLEDGE_STATE_POLICY_VERSION = "ks-002.segment.v1" as const;
export const KNOWLEDGE_STATE_POLICY = Object.freeze({ independentSuccesses: 3, reviewIntervalMs: 24 * 60 * 60 * 1000, contradictionsBeforeDowngrade: 2 });
export type KnowledgeState = "unknown" | "needs_practice" | "mastered";
export interface KnowledgeCriterionState {
  id: string;
  label: string;
  required: boolean;
  assessmentCoverage: "available" | "partial" | "not_assessed";
  status: "unobserved" | "needs_practice" | "demonstrated";
  independentSuccesses: number;
  incorrectCount: number;
}
export interface KnowledgeStateEntry {
  knowledgeId: string;
  status: KnowledgeState;
  source: "learning_evidence";
  policyVersion: string;
  standardVersion: string;
  summary: string;
  reasonCodes: string[];
  observedAttempts: number;
  independentAttempts: number;
  independentSuccesses: number;
  latestEvidenceAt: string | null;
  reviewNeeded: boolean;
  criteria: KnowledgeCriterionState[];
}

export interface KnowledgeHistoryObservation {
  criterionId: string;
  use: "scored" | "supporting" | "ungraded";
  outcome: EvidenceOutcome;
  observed: boolean;
  independent: boolean;
}
/** Internal trusted input to the reducer. Never accept this shape from a client.
 * The source adapter proves provenance; aggregateKnowledgeEvidence establishes
 * first exposure and the exact reviewed question/criterion mapping. */
export interface KnowledgeHistoryTask {
  attemptId: string;
  sessionId: string;
  submittedAt: string;
  graphFingerprint: string | null;
  /** Trusted semantic variation, e.g. numeric operands. An explicit null means
   * variation has not been established; old segment histories use geometry. */
  variationFingerprint?: string | null;
  expectedScoredCriteria: string[];
  observations: KnowledgeHistoryObservation[];
  exclusionReasons: string[];
}
const chronological = (a: KnowledgeHistoryTask, b: KnowledgeHistoryTask) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || a.attemptId.localeCompare(b.attemptId);
const usable = (observation: KnowledgeHistoryObservation) => observation.observed && (observation.outcome === "correct" || observation.outcome === "incorrect");
const unique = <T>(items: T[]) => [...new Set(items)];
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Evaluate a trusted, versioned objective. Reviewed source adapters provide
 * histories for their own registered standards; the segment adapter stays strict.
 * In particular, tests of a complete standard cannot fill production's gaps. */
export function evaluateKnowledgeHistory(objective: KnowledgeObjectiveDefinition, history: readonly KnowledgeHistoryTask[]): KnowledgeStateEntry {
  const tasks = [...history].sort(chronological);
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.attemptId) || !Number.isFinite(Date.parse(task.submittedAt))) throw new Error("Invalid knowledge history task identity or time");
    ids.add(task.attemptId);
    if (task.observations.some(item => !objective.criteria.some(criterion => criterion.id === item.criterionId))) throw new Error("Unknown knowledge criterion in history");
  }
  const required = objective.criteria.filter(criterion => criterion.required);
  const scored = (task: KnowledgeHistoryTask) => task.observations.filter(item => item.use === "scored" && usable(item));
  const effectiveSuccess = (task: KnowledgeHistoryTask) => task.expectedScoredCriteria.length > 0
    && task.expectedScoredCriteria.every(id => task.observations.some(item => item.criterionId === id && item.use === "scored" && usable(item) && item.independent && item.outcome === "correct"))
    && !scored(task).some(item => item.outcome === "incorrect");
  const observedTasks = tasks.filter(task => task.observations.some(usable));
  const scoredTasks = tasks.filter(task => scored(task).length > 0);
  // A scoped arithmetic answer can be independently given without proving the
  // complete knowledge point. Keep that fact in the attempt denominator;
  // successful tasks below still require all mapped core scored checks.
  const independentTasks = tasks.filter(task => task.observations.some(item => usable(item) && item.independent));
  const successTasks = tasks.filter(effectiveSuccess);

  const criteria = objective.criteria.map<KnowledgeCriterionState>(criterion => {
    // A local supporting check, e.g. AB=BA, does not establish full-list
    // deduplication. Optional arithmetic targets can retain supporting facts.
    const attempts = tasks.map(task => ({ task, observations: task.observations.filter(item => item.criterionId === criterion.id && usable(item) && (item.use === "scored" || !criterion.required && item.use === "supporting")) }))
      .filter(item => item.observations.length > 0);
    const successes = attempts.filter(item => item.observations.some(observation => observation.independent && observation.outcome === "correct") && !item.observations.some(observation => observation.outcome === "incorrect"));
    const incorrect = attempts.filter(item => item.observations.some(observation => observation.outcome === "incorrect"));
    const lastSuccess = successes.at(-1)?.task;
    const lastIncorrect = incorrect.at(-1)?.task;
    const demonstrated = !!lastSuccess && (!lastIncorrect || chronological(lastSuccess, lastIncorrect) > 0);
    return { id: criterion.id, label: criterion.label, required: criterion.required, assessmentCoverage: criterion.assessmentCoverage,
      status: demonstrated ? "demonstrated" : attempts.length ? "needs_practice" : "unobserved",
      independentSuccesses: successes.length, incorrectCount: incorrect.length };
  });

  // Replaying from source avoids trusting cached states or old parent markings.
  // Once earned, mastery survives one contrary task while requesting a check.
  // Two unresolved, independent contrary tasks downgrade; a fresh correct check
  // resolves only the criterion it actually assesses, not every open concern.
  let mastered = false, wasDowngraded = false, epoch = 0;
  const concerns = new Map<string, { attemptId: string; independent: boolean }[]>();
  const latestRequired = new Map<string, "correct" | "incorrect">();
  const successfulSince: KnowledgeHistoryTask[] = [];
  const standardComplete = required.length > 0 && required.every(criterion => criterion.assessmentCoverage !== "not_assessed");
  let hasVariation = false, hasLaterReview = false;
  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index]!;
    for (const criterion of required) {
      const items = scored(task).filter(item => item.criterionId === criterion.id);
      const incorrect = items.filter(item => item.outcome === "incorrect");
      const correct = items.some(item => item.outcome === "correct" && item.independent);
      if (incorrect.some(item => item.independent)) latestRequired.set(criterion.id, "incorrect");
      else if (correct) latestRequired.set(criterion.id, "correct");
      if (mastered) {
        if (incorrect.length) concerns.set(criterion.id, [...(concerns.get(criterion.id) ?? []), { attemptId: task.attemptId, independent: incorrect.some(item => item.independent) }]);
        else if (correct) concerns.delete(criterion.id);
      }
    }
    if (mastered) {
      const independentContraryTasks = new Set([...concerns.values()].flat().filter(item => item.independent).map(item => item.attemptId));
      if (independentContraryTasks.size >= KNOWLEDGE_STATE_POLICY.contradictionsBeforeDowngrade) {
        mastered = false; wasDowngraded = true; epoch = index + 1;
        latestRequired.clear(); successfulSince.length = 0;
      }
    }
    if (index >= epoch && effectiveSuccess(task)) successfulSince.push(task);
    hasVariation = new Set(successfulSince.flatMap(item => {
      const fingerprint = item.variationFingerprint === undefined ? item.graphFingerprint : item.variationFingerprint;
      return fingerprint ? [fingerprint] : [];
    })).size >= 2;
    hasLaterReview = successfulSince.some((later, laterIndex) => successfulSince.slice(0, laterIndex).some(earlier =>
      earlier.sessionId !== later.sessionId && Date.parse(later.submittedAt) - Date.parse(earlier.submittedAt) >= KNOWLEDGE_STATE_POLICY.reviewIntervalMs));
    if (!mastered && standardComplete && required.every(criterion => latestRequired.get(criterion.id) === "correct")
      && successfulSince.length >= KNOWLEDGE_STATE_POLICY.independentSuccesses && hasVariation && hasLaterReview) {
      mastered = true; concerns.clear();
    }
  }

  const status: KnowledgeState = scoredTasks.length === 0 ? "unknown" : mastered ? "mastered" : "needs_practice";
  const reviewNeeded = mastered && concerns.size > 0;
  const reasons: string[] = [];
  if (!scoredTasks.length) reasons.push(observedTasks.length ? "supporting_only" : "no_usable_evidence");
  if (!standardComplete) reasons.push("assessment_gap");
  if (criteria.some(criterion => criterion.required && criterion.status !== "demonstrated")) reasons.push("required_coverage_incomplete");
  if (successfulSince.length < KNOWLEDGE_STATE_POLICY.independentSuccesses) reasons.push("independent_successes_insufficient");
  if (!hasVariation) reasons.push("variation_unverified");
  if (!hasLaterReview) reasons.push("later_review_missing");
  const excluded = unique(tasks.flatMap(task => task.exclusionReasons));
  if (excluded.some(reason => ["answer_exposed", "math_hint", "help_unknown"].includes(reason))) reasons.push("helped_or_uncertain");
  if (excluded.some(reason => ["repeated_attempt", "prior_exposure", "same_task_followup", "repeated_task"].includes(reason))) reasons.push("repeated_task_excluded");
  if (excluded.includes("invalid_quality")) reasons.push("unreliable_evidence_excluded");
  if (excluded.includes("unscored")) reasons.push("ungraded_expression");
  if (reviewNeeded) reasons.push("verification_needed");
  if (wasDowngraded && !mastered) reasons.push("repeated_difficulty");
  if (mastered) reasons.push("mastery_criteria_met");
  const missing = criteria.filter(criterion => criterion.required && criterion.status !== "demonstrated");
  const gap = criteria.filter(criterion => criterion.required && criterion.assessmentCoverage === "not_assessed");
  let summary: string;
  if (status === "unknown") summary = observedTasks.length
    ? "已记录局部表现，尚未验证这个知识点的核心目标。未知不代表不会。"
    : excluded.includes("invalid_quality") ? "作答记录尚不能可靠评分，等待可核验的答题证据。"
    : "尚无可判定对错的答题证据。未知不代表不会。";
  else if (mastered) summary = reviewNeeded ? "此前已达到掌握标准；最近遇到一次需要核查的困难，安排新题复查后再判断。" : "核心目标已有独立表现，并通过不同任务与隔时新题的复查。";
  else if (wasDowngraded) summary = "在不同新题中再次遇到困难，已转为待巩固；保留此前学会的记录，补练后重新验证。";
  else if (gap.length) summary = `已记录 ${observedTasks.length} 次有效作答。还需验证${gap.map(criterion => `“${criterion.label}”`).join("、")}，目前不能认定完全掌握。`;
  else if (missing.length) summary = `已记录 ${observedTasks.length} 次有效作答。还需独立验证${missing.map(criterion => `“${criterion.label}”`).join("、")}。`;
  else summary = "已有部分独立表现，还需要更多新题和隔时复查来确认稳定掌握。";
  return { knowledgeId: objective.knowledgeId, status, source: "learning_evidence", policyVersion: KNOWLEDGE_STATE_POLICY_VERSION,
    standardVersion: objective.standardVersion, summary, reasonCodes: reasons,
    observedAttempts: observedTasks.length, independentAttempts: independentTasks.length, independentSuccesses: successTasks.length,
    latestEvidenceAt: observedTasks.at(-1)?.submittedAt ?? null, reviewNeeded, criteria };
}

/** Entry point for the production projection. Invalid/mixed/conflicting rows
 * fail the rebuild rather than silently creating a trustworthy-looking state. */
export function aggregateKnowledgeEvidence(raw: readonly KnowledgeEvidence[]): KnowledgeStateEntry[] {
  const rows = raw.map(item => knowledgeEvidenceSchema.parse(item));
  if (new Set(rows.map(item => `${item.userId}:${item.learnerId}`)).size > 1) throw new Error("Knowledge evidence spans multiple learners");
  const attempts = new Map<string, { base: string; rows: Map<string, KnowledgeEvidence> }>();
  for (const evidence of rows) {
    const { knowledgeId, criterionId, check, ...shared } = evidence;
    const base = canonical(shared), key = `${knowledgeId}:${criterionId}:${check}`;
    const attempt = attempts.get(evidence.source.attemptId);
    if (attempt && attempt.base !== base) throw new Error("Conflicting immutable attempt evidence");
    if (attempt) attempt.rows.set(key, evidence);
    else attempts.set(evidence.source.attemptId, { base, rows: new Map([[key, evidence]]) });
  }
  const ordered = [...attempts.values()].map(attempt => [...attempt.rows.values()]).sort((a, b) =>
    Date.parse(a[0]!.source.submittedAt) - Date.parse(b[0]!.source.submittedAt) || a[0]!.source.attemptId.localeCompare(b[0]!.source.attemptId));
  const histories = new Map(SEGMENT_KNOWLEDGE_OBJECTIVES.map(objective => [objective.knowledgeId, [] as KnowledgeHistoryTask[]]));
  const seenQuestions = new Set<string>(), seenGraphs = new Set<string>();
  for (const attemptRows of ordered) {
    const first = attemptRows[0]!, source = first.source, mapping = SEGMENT_QUESTION_EVIDENCE[source.questionId];
    const fresh = !seenQuestions.has(source.questionFingerprint) && (source.graphFingerprint === null || !seenGraphs.has(source.graphFingerprint));
    seenQuestions.add(source.questionFingerprint);
    if (source.graphFingerprint) seenGraphs.add(source.graphFingerprint);
    for (const objective of SEGMENT_KNOWLEDGE_OBJECTIVES) {
      const relevant = attemptRows.filter(row => row.knowledgeId === objective.knowledgeId);
      if (!relevant.length) continue;
      const classified = relevant.map(row => ({ row, eligibility: classifyKnowledgeEvidence(row) }));
      histories.get(objective.knowledgeId)!.push({ attemptId: source.attemptId, sessionId: source.sessionId, submittedAt: source.submittedAt,
        graphFingerprint: source.graphFingerprint,
        expectedScoredCriteria: unique(Object.values(mapping.checks).flatMap(target => target?.knowledgeId === objective.knowledgeId && target.use === "scored" && target.criterionId ? [target.criterionId] : [])),
        observations: classified.map(({ row, eligibility }) => ({ criterionId: row.criterionId, use: mapping.checks[row.check]!.use as KnowledgeHistoryObservation["use"],
          outcome: eligibility.outcome, observed: eligibility.observed, independent: eligibility.independent && fresh })),
        exclusionReasons: unique([...classified.flatMap(item => item.eligibility.reasons), ...(!fresh ? ["repeated_task"] : [])]),
      });
    }
  }
  return SEGMENT_KNOWLEDGE_OBJECTIVES.map(objective => evaluateKnowledgeHistory(objective, histories.get(objective.knowledgeId)!));
}
