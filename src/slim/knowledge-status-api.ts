import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import registeredStandards from "./knowledge-status-registry.json" with { type: "json" };

export const knowledgeStatuses = ["needs_practice", "unknown", "mastered"] as const;
export type KnowledgeStatus = (typeof knowledgeStatuses)[number];
export const knowledgeStatusLabels: Record<KnowledgeStatus, string> = {
  needs_practice: "待巩固", unknown: "未知", mastered: "完全掌握",
};
const policyVersion = "ks-002.segment.v1" as const;
const standards: Record<string, {standardVersion:string;criteria:readonly {id:string;required:boolean;assessmentCoverage:string}[]}> = registeredStandards;
const legacyKnowledgeIds = ["math-2a-u01-04", "studyc-count-segments"];
export type KnowledgeCriterionState = {
  id: string;
  label: string;
  required: boolean;
  assessmentCoverage: "available" | "partial" | "not_assessed";
  status: "unobserved" | "needs_practice" | "demonstrated";
  independentSuccesses: number;
  incorrectCount: number;
};
export type KnowledgeStatusEntry = {
  knowledgeId: string;
  status: KnowledgeStatus;
  source: "learning_evidence";
  policyVersion: typeof policyVersion;
  standardVersion: "ks-001.segment.v1" | "ks-004.curriculum.v1";
  summary: string;
  reasonCodes: string[];
  observedAttempts: number;
  /** Distinct usable independent observations, including scoped support such as a total. */
  independentAttempts: number;
  /** Complete scored core-task successes; support-only success cannot establish mastery. */
  independentSuccesses: number;
  latestEvidenceAt: string | null;
  reviewNeeded: boolean;
  criteria: KnowledgeCriterionState[];
};
export type KnowledgeStatusMap = Record<string, KnowledgeStatusEntry>;
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown, max: number): value is string => typeof value === "string" && !!value.trim() && value.length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const choice = <T extends string>(value: unknown, choices: readonly T[]): value is T => typeof value === "string" && choices.includes(value as T);
function invalidResponse(): never { throw new AuthApiError("invalid_response", "知识点状态未能完整读取，请重试。"); }

function parseEntry(raw: unknown): KnowledgeStatusEntry {
  if (!object(raw) || typeof raw.knowledgeId !== "string" || !Object.hasOwn(standards, raw.knowledgeId)
    || !choice(raw.status, knowledgeStatuses) || raw.source !== "learning_evidence"
    || raw.policyVersion !== policyVersion || raw.standardVersion !== standards[raw.knowledgeId].standardVersion || !text(raw.summary, 1000)
    || !Array.isArray(raw.reasonCodes) || raw.reasonCodes.length > 30 || raw.reasonCodes.some(reason => !text(reason, 100))
    || new Set(raw.reasonCodes).size !== raw.reasonCodes.length
    || !count(raw.observedAttempts) || !count(raw.independentAttempts) || !count(raw.independentSuccesses)
    || raw.independentAttempts > raw.observedAttempts || raw.independentSuccesses > raw.independentAttempts
    || !(raw.latestEvidenceAt === null || (typeof raw.latestEvidenceAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw.latestEvidenceAt) && Number.isFinite(Date.parse(raw.latestEvidenceAt))))
    || (raw.observedAttempts > 0 && raw.latestEvidenceAt === null) || typeof raw.reviewNeeded !== "boolean"
    || !Array.isArray(raw.criteria) || raw.criteria.length !== standards[raw.knowledgeId].criteria.length) return invalidResponse();
  const criteria: KnowledgeCriterionState[] = [];
  for (const criterion of raw.criteria) {
    const expected = object(criterion) ? standards[raw.knowledgeId].criteria.find(item => item.id === criterion.id) : undefined;
    if (!object(criterion) || typeof criterion.id !== "string" || !expected
      || criteria.some(item => item.id === criterion.id) || !text(criterion.label, 100) || typeof criterion.required !== "boolean"
      || !choice(criterion.assessmentCoverage, ["available", "partial", "not_assessed"])
      || criterion.required !== expected.required
      || criterion.assessmentCoverage !== expected.assessmentCoverage
      || !choice(criterion.status, ["unobserved", "needs_practice", "demonstrated"])
      || !count(criterion.independentSuccesses) || !count(criterion.incorrectCount)
      || criterion.independentSuccesses > raw.independentAttempts || criterion.incorrectCount > raw.observedAttempts
      || (criterion.status === "demonstrated" && criterion.independentSuccesses === 0)
      || (criterion.status === "unobserved" && (criterion.independentSuccesses !== 0 || criterion.incorrectCount !== 0))
      || (criterion.assessmentCoverage === "not_assessed" && criterion.status !== "unobserved")) return invalidResponse();
    criteria.push({id: criterion.id, label: criterion.label, required: criterion.required, assessmentCoverage: criterion.assessmentCoverage,
      status: criterion.status, independentSuccesses: criterion.independentSuccesses, incorrectCount: criterion.incorrectCount});
  }
  if (!criteria.some(criterion => criterion.required) || (raw.status === "mastered" && (raw.independentSuccesses < 3
    || criteria.some(criterion => criterion.required && criterion.status !== "demonstrated")))) return invalidResponse();
  return {
    knowledgeId: raw.knowledgeId, status: raw.status, source: "learning_evidence", policyVersion, standardVersion: raw.standardVersion as KnowledgeStatusEntry["standardVersion"],
    summary: raw.summary, reasonCodes: raw.reasonCodes as string[], observedAttempts: raw.observedAttempts,
    independentAttempts: raw.independentAttempts, independentSuccesses: raw.independentSuccesses,
    latestEvidenceAt: raw.latestEvidenceAt as string | null, reviewNeeded: raw.reviewNeeded, criteria,
  };
}

export function parseKnowledgeStatuses(raw: unknown): KnowledgeStatusMap {
  if (!object(raw) || raw.authority !== "learning_evidence" || !Array.isArray(raw.entries)) return invalidResponse();
  // An older server can truthfully report that evaluation has not started.
  // Parent markings or an incomplete computed projection must never pass here.
  if (raw.evaluation === "not_started" && raw.entries.length === 0) return {};
  const expectedIds = raw.entries.length === legacyKnowledgeIds.length ? legacyKnowledgeIds : Object.keys(standards);
  if (raw.evaluation !== "computed" || raw.policyVersion !== policyVersion || raw.entries.length !== expectedIds.length) return invalidResponse();
  const statuses: KnowledgeStatusMap = {};
  for (const value of raw.entries) {
    const entry = parseEntry(value);
    if (!expectedIds.includes(entry.knowledgeId) || Object.hasOwn(statuses, entry.knowledgeId)) return invalidResponse();
    statuses[entry.knowledgeId] = entry;
  }
  return statuses;
}

export function createKnowledgeStatusApi(request: Request) {
  return {
    async load(signal?: AbortSignal, isCurrent: () => boolean = () => true): Promise<KnowledgeStatusMap> {
      throwIfAborted(signal);
      if (!isCurrent()) throw new DOMException("The account changed.", "AbortError");
      const result = await request<unknown>("/v1/study/knowledge-statuses", { signal });
      throwIfAborted(signal);
      if (!isCurrent()) throw new DOMException("The account changed.", "AbortError");
      return parseKnowledgeStatuses(result);
    },
  };
}
