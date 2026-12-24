import { fileURLToPath } from "node:url";
import { reviewedMarketSourceSchema, type ReviewedMarketSource } from "./contracts.js";
import { gradeFractionTask } from "./grader.js";
import { loadPinnedCoursePackage, projectReviewedMarketCourse, type ReviewedReleasePin } from "./packages.js";

/** The approval boundary lives in reviewed source, never in caller-supplied metadata.
 * Changing any lesson text, grading input, hint or asset requires a new pin/review. */
const releases: readonly ReviewedReleasePin[] = Object.freeze([Object.freeze({
  kind: "reviewed_market_course" as const,
  courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488",
  packageDirectory: "fraction-garden/1",
}), Object.freeze({
  kind: "reviewed_market_course" as const,
  courseId: "fraction-bottles", releaseId: "fraction-bottles-v1", version: 1,
  contentSha256: "13c367f9f45566e81bebe8ac831392da1bea635440ed126c654b3e36fb590487",
  packageDirectory: "fraction-bottles/1",
})]);
// Resolves identically from src/market-courses and dist/market-courses.
const packageRoot = fileURLToPath(new URL("../../course-packages/", import.meta.url));

function findReleasePin(source: ReviewedMarketSource) {
  return releases.find(r => r.courseId === source.courseId && r.releaseId === source.releaseId
    && r.version === source.version && r.contentSha256 === source.contentSha256);
}

/** Check a verified, frozen session without reopening files or exposing package paths. */
export function isPinnedMarketSource(source: ReviewedMarketSource) {
  return !!findReleasePin(source);
}

export async function resolveReviewedMarketSource(rawSource: unknown) {
  const pin = findReleasePin(reviewedMarketSourceSchema.parse(rawSource));
  if (!pin) throw new Error("course_release_not_approved");
  return loadPinnedCoursePackage(packageRoot, pin);
}

/** The package projection remains independent of deployment readiness. */
export async function listReviewedMarketCourses() {
  return Promise.all(releases.map(async pin => projectReviewedMarketCourse(await loadPinnedCoursePackage(packageRoot, pin))));
}

/** Published metadata only; pinned package verification precedes every projection. */
export async function publishedReviewedMarketCourses(nativeReady: boolean) {
  return (await listReviewedMarketCourses()).map(course => ({ ...course,
    estimatedMinutes: course.id === "fraction-garden" ? 12 : course.estimatedMinutes,
    source: { kind: "reviewed_market_course" as const, courseId: course.id, releaseId: course.releaseId, version: course.version, contentSha256: course.contentSha256 },
    availability: nativeReady ? "ready" as const : "unavailable" as const,
    unavailableReason: nativeReady ? null : "原生课堂服务暂时不可用，请稍后再试。",
  }));
}

/** A future session passes its frozen source reference, never a client-supplied task/rule. */
export async function gradeReviewedMarketTask(rawSource: unknown, taskId: string, rawAnswer: unknown) {
  const release = await resolveReviewedMarketSource(rawSource);
  const task = release.manifest.tasks.find(t => t.id === taskId);
  if (!task) throw new Error("course_task_not_found");
  return gradeFractionTask(task, rawAnswer);
}
