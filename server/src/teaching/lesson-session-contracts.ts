import type { StudentStepView } from "./course-contracts.js";
import type { SegmentResponseKind } from "./segment-lesson-pack.js";
import type { AdaptiveChildChoice, AdaptivePlan, AdaptivePresentation } from './adaptive-segment-course.js';

export type AdultHelp = "none" | "access_only" | "math_hint" | "answer" | "unknown";
export interface LessonDraft {
  pairs: { from: string; to: string }[];
  pairEvents: { kind: "add" | "remove"; from: string; to: string }[];
  total: number | null;
  text: string;
  endpointIds: string[];
  betweenIds: string[];
  choice: "same" | "different" | null;
  groupCounts: { startId: string; count: number | null }[];
  adultHelp: AdultHelp;
}
export const EMPTY_LESSON_DRAFT: LessonDraft = {
  pairs: [], pairEvents: [], total: null, text: "", endpointIds: [], betweenIds: [],
  choice: null, groupCounts: [], adultHelp: "unknown",
};
export type LessonActionName = "submit" | "next" | "skip" | "pause" | "resume" | "request_help" | "ack_help" | 'clarify_concept';
interface ActionBase { clientRequestId: string; expectedVersion: number; stepId: string }
export type LessonAction = ActionBase & (
  | { action: "submit"; answer: LessonDraft }
  | { action: "pause" | "skip"; draft: LessonDraft | null }
  | { action: "next" | "request_help" }
  | { action: 'resume';adultAvailability?:'present'|'start_only'|'none' }
  | { action:'clarify_concept';answer:'yes'|'no'|'unsure';adultHelp:AdultHelp }
  | { action: "ack_help"; deliveryId: string }
);
export interface LessonReceipt {
  clientRequestId: string;
  action: "start" | LessonActionName;
  sessionVersion: number;
  appliedAt: string;
}
export interface LessonHelpSnapshot {
  adultHelp: AdultHelp;
  acknowledgedLevel: "I" | "P" | "E";
  pendingDelivery: boolean;
  priorQuestionSeen: boolean;
  priorGraphSeen: boolean;
  priorExposureLevel: "none" | "seen" | "P" | "E" | "unknown";
  independence: "I" | "P" | "E" | "unknown";
}
/** Safe feedback contains statuses only, never expected totals or missing pairs. */
export interface LessonChecks {
  coverage?: "unobserved" | "incomplete" | "complete";
  deduplication?: "unobserved" | "unique" | "repeated";
  validity?: "unobserved" | "valid" | "invalid";
  groups?: "unobserved" | "correct" | "incorrect";
  total?: "unobserved" | "correct" | "incorrect";
  addition?: "unobserved" | "correct" | "incorrect";
  endpoints?: "unobserved" | "correct" | "incorrect";
  between?: "unobserved" | "correct" | "incorrect";
  sameSegment?: "unobserved" | "correct" | "incorrect";
  explanation?: "unobserved" | "recorded";
}
export interface LessonAttempt {
  id: string;
  questionId: string;
  number: number;
  first: boolean;
  response: LessonDraft;
  helpSnapshot: LessonHelpSnapshot;
  checks: LessonChecks;
  submittedAt: string;
}
export interface LessonDelivery {
  deliveryId: string;
  helpId: string;
  kind: "instruction" | "hint";
  level: "P" | "E";
  text: string;
  status: "issued" | "acknowledged";
}
export interface LessonSessionSummary {
  purpose?:'formal'|'diagnostic';preparationId?:string;
  practice?:{id:string;title:string;reason:string;kind:'diagnostic'|'practice'|'review';freshness:'fresh'|'seen'};
  id: string;
  courseId: string;
  courseVersion: number;
  learnerId: string;
  learnerCardVersion: number;
  version: number;
  status: "active" | "paused" | "completed";
  stepIndex: number;
  stepCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}
export interface LessonSessionView extends LessonSessionSummary {
  adaptation?:{ruleVersion:'segment-adaptation-v1';route:AdaptivePlan['route'];presentation:AdaptivePresentation;assessmentStatus:'not_yet_assessed'|'no_fresh_question'|'deferred'};
  conceptClarification?:{prompt:string;answer:'yes'|'no'|'unsure'|null};
  currentStep: (StudentStepView & {
    responseKind: SegmentResponseKind;
    context: { questionId: string; step: StudentStepView; answer: LessonDraft | null } | null;
  }) | null;
  draft: LessonDraft | null;
  attempts: LessonAttempt[];
  feedback: { text: string; checks: LessonChecks } | null;
  delivery: LessonDelivery | null;
  capabilities: { canSubmit: boolean; canNext: boolean; canSkip: boolean; canPause: boolean; canResume: boolean; canRequestHelp: boolean;canClarifyConcept?:boolean };
  lastOperation: LessonReceipt | null;
}
export interface LessonRecord {
  session: LessonSessionSummary;
  attempts: LessonAttempt[];
  events: { id: string; sequence: number; kind: string; questionId: string | null; createdAt: string; data: Record<string, unknown> }[];
}
