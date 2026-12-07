import { z } from "zod";
import type { LearnerFields } from "../services/learner.js";
import type { KnowledgeStateEntry } from "../teaching/knowledge-state.js";
import { reviewedMarketSourceSchema } from "../market-courses/contracts.js";

export const COURSE_CONTEXT_SCHEMA_VERSION = "om-001.context.v1" as const;
export const courseContextRequestSchema = z.object({
  studySetId: z.uuid(),
  materialId: z.uuid(),
  materialVersion: z.number().int().positive().max(2147483646),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type CourseContextRequest = z.infer<typeof courseContextRequestSchema>;

/** Source selection for the market-first path. Material ownership checks keep
 * their existing contract; a published release is not a synthetic private upload.
 * MKT-002 will persist the market context with the authenticated learner. */
export const courseInputSourceSchema = z.discriminatedUnion("kind", [
  courseContextRequestSchema.extend({ kind: z.literal("uploaded_material") }).strict(),
  reviewedMarketSourceSchema,
]);
export type CourseInputSource = z.infer<typeof courseInputSourceSchema>;

export interface VerifiedAttemptContext {
  stream: "segment" | "curriculum";
  attemptId: string;
  sessionId: string;
  taskId: string;
  submittedAt: string;
  answer: unknown;
  observations: {
    knowledgeId: string;
    criterionId: string;
    use: "scored" | "supporting" | "ungraded";
    outcome: string;
    observed: boolean;
    independent: boolean;
    helpLevel: "I" | "P" | "E" | "unknown";
    exclusionReasons: string[];
  }[];
}

/** These are conservative exposure observations, not scored evidence. An event
 * can prevent assuming a question is unseen; it can never establish mastery. */
export interface CourseExposureObservation {
  stream: "segment" | "curriculum";
  eventId: string;
  sessionId: string;
  stepId: string | null;
  sequence: number;
  kind: string;
  occurredAt: string;
  questionFingerprint: string | null;
  graphFingerprint: string | null;
  deliveryId: string | null;
  helpLevel: "P" | "E" | "unknown" | null;
  adultHelp: "none" | "access_only" | "math_hint" | "answer" | "unknown" | null;
  /** Delivery state, not a hint counter. A grading_feedback_issued event is
   * unconfirmed corrective feedback, distinct from help_acknowledged. */
  display: "issued" | "acknowledged" | "not_applicable";
}

/** Private generation input. Do not serialize this object to a child route or
 * pass it wholesale to a tutoring turn. CourseSpec supplies separate projections. */
export interface CourseContextSnapshot {
  schemaVersion: typeof COURSE_CONTEXT_SCHEMA_VERSION;
  visibility: "server_private";
  ownerId: string;
  contracts: { courseSpecVersion: string; teachingBriefVersion: string };
  learner: {
    id: string;
    cardVersion: number | null;
    source: "parent" | null;
    confirmed: boolean;
    fields: LearnerFields;
    cardSha256: string;
  };
  material: {
    studySetId: string;
    id: string;
    version: number;
    title: string;
    body: string;
    sourceSha256: string;
    geometryStatus: "unverified";
    childExposure: "unknown";
    sourceFiles: {
      id: string;
      sha256: string;
      extractedMaterialVersion: 1;
      mapsCurrentVersion: boolean;
      pages: { pageNumber: number; start: number; end: number }[];
    }[];
  };
  knowledge: {
    authority: "learning_evidence";
    policyVersion: string;
    standardVersions: string[];
    sourceDigest: string;
    entries: KnowledgeStateEntry[];
    excludedAttempts: number;
    verifiedAttemptCount: number;
    recentVerifiedAttempts: VerifiedAttemptContext[];
    recentAttemptsTruncated: boolean;
  };
  exposure: {
    authority: "conservative_owned_events";
    sourceDigest: string;
    eventCount: number;
    recentEvents: CourseExposureObservation[];
    seenQuestionFingerprints: string[];
    seenGraphFingerprints: string[];
    truncated: boolean;
  };
}

export interface SavedCourseContext {
  id: string;
  sha256: string;
  createdAt: string;
  snapshot: CourseContextSnapshot;
}
