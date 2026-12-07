/** New reviewed-release metadata is separate from the legacy four-course player.
 * No start action is offered until its StudyC runtime is integrated. */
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
  coverKind: "fraction_area";
  maturity: "reviewed_sample";
  maturityLabel: "审核样课·试用";
  sourceLabel: string;
  adaptationPaths: ["standard", "supplement"];
  availability: "integration_pending";
}
const fields = ["kind", "id", "releaseId", "version", "contentSha256", "runtime", "title", "subtitle", "subject", "level", "estimatedMinutes", "topics", "objectives", "prerequisites", "selfLearningBoundary", "coverKind", "maturity", "maturityLabel", "sourceLabel", "adaptationPaths", "availability"];
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 2000;
const id = (v: unknown) => typeof v === "string" && /^[a-z][a-z0-9-]{0,79}$/.test(v);
const integer = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= max;
const texts = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= 12 && v.every(text);
export function parseReviewedMarketCourse(input: unknown): ReviewedMarketCourse {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_reviewed_market_course");
  const v = input as Record<string, unknown>;
  if (Object.keys(v).length !== fields.length || !fields.every(f => Object.hasOwn(v, f))
    || v.kind !== "reviewed_market_course" || !id(v.id) || !id(v.releaseId) || !integer(v.version, 2147483646)
    || typeof v.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.contentSha256)
    || v.runtime !== "openmaic_reviewed_html.v1" || !text(v.title) || !text(v.subtitle) || v.subject !== "math"
    || v.level !== "六年级上册" || !integer(v.estimatedMinutes, 120) || !texts(v.topics) || !texts(v.objectives)
    || !texts(v.prerequisites) || !text(v.selfLearningBoundary) || v.coverKind !== "fraction_area"
    || v.maturity !== "reviewed_sample" || v.maturityLabel !== "审核样课·试用" || !text(v.sourceLabel)
    || !Array.isArray(v.adaptationPaths) || v.adaptationPaths.length !== 2 || v.adaptationPaths[0] !== "standard" || v.adaptationPaths[1] !== "supplement"
    || v.availability !== "integration_pending") throw new Error("invalid_reviewed_market_course");
  return structuredClone(input) as ReviewedMarketCourse;
}
