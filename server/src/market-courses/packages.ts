import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { reviewedCoursePackageSchema, type ReviewedCoursePackage, type ReviewedMarketSource } from "./contracts.js";

export const bytesSha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
export const packageContentHash = (value: ReviewedCoursePackage) => courseContentHash(reviewedCoursePackageSchema.parse(value));
/** Internal authoring/import check. Structural validity is NOT editorial approval. */
export async function inspectCoursePackage(directory: string) {
  const root = await realpath(directory);
  async function readLocal(name: string, limit: number) {
    const path = join(root, name), info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > limit || dirname(await realpath(path)) !== root)
      throw new Error("course_package_invalid_file");
    return readFile(path);
  }
  const manifest = reviewedCoursePackageSchema.parse(JSON.parse((await readLocal("manifest.json", 128_000)).toString("utf8")));
  for (const asset of manifest.assets) {
    const bytes = await readLocal(asset.path, 2_000_000);
    if (bytes.length !== asset.bytes || bytesSha256(bytes) !== asset.sha256) throw new Error("course_package_asset_mismatch");
  }
  return { manifest, contentSha256: packageContentHash(manifest) };
}
export interface ReviewedReleasePin extends ReviewedMarketSource { packageDirectory: string }

// Private brand means projections/binding cannot accidentally accept an uninspected manifest.
const approved = Symbol("approved_market_release");
const approvalHashes = new WeakMap<ApprovedMarketRelease, string>();
export interface ApprovedMarketRelease {
  readonly [approved]: true;
  readonly manifest: ReviewedCoursePackage;
  readonly source: ReviewedMarketSource;
}
/** `pin` comes ONLY from the code-reviewed catalogue, not a request or the package itself. */
export async function loadPinnedCoursePackage(packageRoot: string, pin: ReviewedReleasePin): Promise<ApprovedMarketRelease> {
  const directory = resolve(packageRoot, pin.packageDirectory);
  const { manifest, contentSha256 } = await inspectCoursePackage(directory);
  if (manifest.contentStatus !== "reviewed" || contentSha256 !== pin.contentSha256
    || manifest.courseId !== pin.courseId || manifest.releaseId !== pin.releaseId || manifest.version !== pin.version)
    throw new Error("course_release_not_approved");
  const result: ApprovedMarketRelease = { [approved]: true, manifest, source: { kind: "reviewed_market_course", courseId: pin.courseId,
    releaseId: pin.releaseId, version: pin.version, contentSha256 } };
  approvalHashes.set(result, contentSha256);
  return result;
}
export function assertApprovedRelease(release: ApprovedMarketRelease) {
  if (release[approved] !== true || approvalHashes.get(release) !== release.source.contentSha256 || release.manifest.contentStatus !== "reviewed"
    || packageContentHash(release.manifest) !== release.source.contentSha256
    || release.manifest.courseId !== release.source.courseId || release.manifest.releaseId !== release.source.releaseId
    || release.manifest.version !== release.source.version) throw new Error("course_release_not_approved");
}
/** No HTML, paths, answer rules, task operands, hidden hints or personal source data. */
export function projectReviewedMarketCourse(release: ApprovedMarketRelease) {
  assertApprovedRelease(release);
  const m = release.manifest, info = m.metadata;
  return {
    kind: "reviewed_market_course" as const, id: m.courseId, releaseId: m.releaseId, version: m.version,
    contentSha256: release.source.contentSha256, runtime: m.runtime,
    title: info.title, subtitle: info.subtitle, subject: info.subject, level: info.level,
    estimatedMinutes: info.estimatedMinutes, topics: [...info.topics], objectives: [...info.objectives],
    prerequisites: [...info.prerequisites], selfLearningBoundary: info.selfLearningBoundary,
    coverKind: info.coverKind, maturity: info.maturity, maturityLabel: info.maturityLabel,
    sourceLabel: m.provenance.textbook.title, adaptationPaths: [...m.teaching.paths],
    // MKT-001 certifies content, not a completed StudyC runtime. No fake apply capability.
    availability: "integration_pending" as const,
  };
}
