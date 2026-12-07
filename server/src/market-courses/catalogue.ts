import { fileURLToPath } from "node:url";
import { reviewedMarketSourceSchema } from "./contracts.js";
import { gradeFractionTask } from "./grader.js";
import { loadPinnedCoursePackage, projectReviewedMarketCourse, type ReviewedReleasePin } from "./packages.js";

/** The approval boundary lives in reviewed source, never in caller-supplied metadata.
 * Changing any lesson text, grading input, hint or asset requires a new pin/review. */
const releases: readonly ReviewedReleasePin[] = Object.freeze([Object.freeze({
  kind: "reviewed_market_course" as const,
  courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488",
  packageDirectory: "fraction-garden/1",
})]);
// Resolves identically from src/market-courses and dist/market-courses.
const packageRoot = fileURLToPath(new URL("../../course-packages/", import.meta.url));

export async function resolveReviewedMarketSource(rawSource: unknown) {
  const source = reviewedMarketSourceSchema.parse(rawSource);
  const pin = releases.find(r => r.courseId === source.courseId && r.releaseId === source.releaseId
    && r.version === source.version && r.contentSha256 === source.contentSha256);
  if (!pin) throw new Error("course_release_not_approved");
  return loadPinnedCoursePackage(packageRoot, pin);
}

/** Internal catalogue until the runtime lands. Existing four-course HTTP routes stay unchanged. */
export async function listReviewedMarketCourses() {
  return Promise.all(releases.map(async pin => projectReviewedMarketCourse(await loadPinnedCoursePackage(packageRoot, pin))));
}

/** A future session passes its frozen source reference, never a client-supplied task/rule. */
export async function gradeReviewedMarketTask(rawSource: unknown, taskId: string, rawAnswer: unknown) {
  const release = await resolveReviewedMarketSource(rawSource);
  const task = release.manifest.tasks.find(t => t.id === taskId);
  if (!task) throw new Error("course_task_not_found");
  return gradeFractionTask(task, rawAnswer);
}
