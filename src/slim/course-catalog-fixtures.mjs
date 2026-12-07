import { readFileSync } from "node:fs";
import { cmSession } from "./course-market-fixtures.mjs";
const published = JSON.parse(readFileSync(new URL("./fixtures/reviewed-fraction-market.json", import.meta.url), "utf8"));
export const reviewedOpening = () => JSON.parse(readFileSync(new URL("./fixtures/reviewed-classroom-opening.json", import.meta.url), "utf8"));
export function catalogReviewedCourse() {
  return { ...structuredClone(published), estimatedMinutes: 12, availability: "ready", unavailableReason: null,
    source: { kind: "reviewed_market_course", courseId: published.id, releaseId: published.releaseId, version: published.version, contentSha256: published.contentSha256 } };
}
export function catalogSummary(runtime = "reviewed_market", overrides = {}) {
  const session = runtime === "legacy" ? cmSession() : reviewedOpening();
  return { runtime, ...Object.fromEntries(["id", "courseId", "courseVersion", "title", "status", "stepIndex", "stepCount", "updatedAt", "createdAt", "completedAt"].map(k => [k, session[k]])), ...overrides };
}
