import { inspectCoursePackage } from "../src/market-courses/packages.js";
import { listReviewedMarketCourses } from "../src/market-courses/catalogue.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log(JSON.stringify({ status: "approved_content_runtime_pending", courses: await listReviewedMarketCourses() }, null, 2));
    return;
  }
  if (args.length !== 2 || args[0] !== "--candidate") throw new Error("Usage: pnpm market:verify [--candidate /path/to/package]");
  const { manifest, contentSha256 } = await inspectCoursePackage(args[1]!);
  // Import inspection intentionally cannot approve/publish a candidate by its self-declared status.
  console.log(JSON.stringify({ status: "inspected_not_approved", courseId: manifest.courseId,
    releaseId: manifest.releaseId, version: manifest.version, contentSha256, assetCount: manifest.assets.length }, null, 2));
}
main().catch(error => { console.error(error instanceof Error ? error.message : "course_package_verification_failed"); process.exitCode = 1; });
