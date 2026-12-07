/** Published native courses keep their own source contract, separate from legacy lessons. */
export interface ReviewedMarketSource { kind: "reviewed_market_course"; courseId: string; releaseId: string; version: number; contentSha256: string }
export interface ReviewedMarketCourse {
  kind: "reviewed_market_course";
  id: string;
  releaseId: string;
  version: number;
  contentSha256: string;
  runtime: "openmaic_reviewed_html.v1";
  title: string;
  subtitle: string;
  subject: "math";
  level: "六年级上册";
  estimatedMinutes: number;
  topics: string[];
  objectives: string[];
  prerequisites: string[];
  selfLearningBoundary: string;
  coverKind: "fraction_area" | "fraction_bottles";
  maturity: "reviewed_sample";
  maturityLabel: "审核样课·试用";
  sourceLabel: string;
  adaptationPaths: ["standard", "supplement"];
  source: ReviewedMarketSource;
  availability: "ready" | "unavailable";
  unavailableReason: string | null;
}
const fields = ["kind", "id", "releaseId", "version", "contentSha256", "runtime", "title", "subtitle", "subject", "level", "estimatedMinutes", "topics", "objectives", "prerequisites", "selfLearningBoundary", "coverKind", "maturity", "maturityLabel", "sourceLabel", "adaptationPaths", "source", "availability", "unavailableReason"];
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 2000;
const id = (v: unknown) => typeof v === "string" && /^[a-z][a-z0-9-]{0,79}$/.test(v);
const integer = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= max;
const texts = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 12 && v.every(text);
export function validReviewedMarketSource(input: unknown): input is ReviewedMarketSource {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const v = input as Record<string, unknown>, keys = ["kind", "courseId", "releaseId", "version", "contentSha256"];
  return Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k)) && v.kind === "reviewed_market_course" && id(v.courseId) && id(v.releaseId) && integer(v.version, 2147483646)
    && typeof v.contentSha256 === "string" && /^[a-f0-9]{64}$/.test(v.contentSha256);
}
export function parseReviewedMarketCourse(input: unknown): ReviewedMarketCourse {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_reviewed_market_course");
  const v = input as Record<string, unknown>;
  if (Object.keys(v).length !== fields.length || !fields.every(f => Object.hasOwn(v, f))
    || v.kind !== "reviewed_market_course" || !id(v.id) || !id(v.releaseId) || !integer(v.version, 2147483646)
    || typeof v.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.contentSha256)
    || v.runtime !== "openmaic_reviewed_html.v1" || !text(v.title) || !text(v.subtitle) || v.subject !== "math"
    || v.level !== "六年级上册" || !integer(v.estimatedMinutes, 120) || !texts(v.topics) || !texts(v.objectives)
    || !texts(v.prerequisites) || !text(v.selfLearningBoundary) || !["fraction_area", "fraction_bottles"].includes(String(v.coverKind))
    || v.maturity !== "reviewed_sample" || v.maturityLabel !== "审核样课·试用" || !text(v.sourceLabel)
    || !Array.isArray(v.adaptationPaths) || v.adaptationPaths.length !== 2 || v.adaptationPaths[0] !== "standard" || v.adaptationPaths[1] !== "supplement"
    || !validReviewedMarketSource(v.source) || v.source.courseId !== v.id || v.source.releaseId !== v.releaseId || v.source.version !== v.version || v.source.contentSha256 !== v.contentSha256
    || !(v.availability === "ready" && v.unavailableReason === null || v.availability === "unavailable" && text(v.unavailableReason))) throw new Error("invalid_reviewed_market_course");
  return structuredClone(input) as ReviewedMarketCourse;
}
